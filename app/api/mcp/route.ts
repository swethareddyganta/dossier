import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { audit, newRunId } from "@/lib/audit";
import { AUDITOR_MODEL, PLANNER_MODEL, RESEARCHER_MODELS, WRITER_MODEL } from "@/lib/dossier/models";
import { auditClaim, runResearch } from "@/lib/dossier/orchestrate";
import { Depth } from "@/lib/dossier/schemas";
import { acquireRunSlot } from "@/lib/security/rate-limit";
import { publicErrorMessage, tokenMatches } from "@/lib/security/request";

/**
 * Dossier as a remote MCP server (Streamable HTTP, stateless).
 *
 * Claude Code:  claude mcp add --transport http dossier https://<host>/api/mcp
 * Set MCP_AUTH_TOKEN to require "Authorization: Bearer <token>".
 */
export const maxDuration = 300;

type ToolExtra = { authInfo?: AuthInfo; requestInfo?: { headers?: Record<string, string | string[] | undefined> } };

function clientKey(extra: ToolExtra | undefined): string {
  if (extra?.authInfo?.clientId) return `mcp:${extra.authInfo.clientId}`;
  const headers = extra?.requestInfo?.headers ?? {};
  const ip = headers["x-real-ip"] ?? headers["x-forwarded-for"];
  const first = Array.isArray(ip) ? ip[0] : ip;
  return `mcp:${(first ?? "unknown").split(",")[0].trim()}`;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const failure = (t: string) => ({ isError: true, content: [{ type: "text" as const, text: t }] });

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "research",
      {
        title: "Research a question with verified citations",
        description:
          "Plan, research in parallel with web search, audit every claim against its source, and write a cited report. Returns markdown with numbered sources and a verification ledger. 'quick' takes about a minute, 'standard' two to three, 'deep' up to four. Use it for questions that need current, sourced facts rather than general knowledge.",
        inputSchema: z.object({
          question: z.string().max(500).describe("The question to answer, as specific as possible."),
          depth: Depth.optional().describe("quick | standard (default) | deep"),
        }),
      },
      async ({ question, depth }, extra) => {
        const client = clientKey(extra as ToolExtra);
        const slot = acquireRunSlot(client);
        if (!slot.ok) {
          audit("mcp.rate_limited", { client, reason: slot.reason });
          return failure(slot.reason);
        }
        const runId = newRunId();
        const started = Date.now();
        audit("mcp.research.started", { runId, client, depth: depth ?? "standard" });
        try {
          const result = await runResearch(question, { depth, budgetMs: 280_000 });
          audit("mcp.research.completed", { runId, client, claims: result.stats, sources: result.sources.length, degraded: result.degraded, durationMs: result.durationMs, costUsd: Number(result.costUsd.toFixed(4)) });
          return text(result.markdown);
        } catch (err) {
          const message = publicErrorMessage(err, `mcp research ${runId}`);
          audit("mcp.research.failed", { runId, client, durationMs: Date.now() - started, message });
          return failure(`Research failed: ${message}`);
        } finally {
          slot.release();
        }
      },
    );

    server.registerTool(
      "audit_claim",
      {
        title: "Check whether a web page supports a claim",
        description:
          "Fetch a URL and judge whether it supports a specific claim: supported, partially supported, unsupported, contradicted, or source unavailable, with a note on what the page actually says. Use it to verify a citation before relying on it.",
        inputSchema: z.object({
          claim: z.string().max(1_000).describe("The statement to check."),
          url: z.string().max(2_000).describe("The page that is supposed to support it."),
          quote: z.string().max(1_000).optional().describe("The passage believed to support the claim, if known."),
        }),
      },
      async ({ claim, url, quote }, extra) => {
        const client = clientKey(extra as ToolExtra);
        const runId = newRunId();
        audit("mcp.audit.started", { runId, client });
        try {
          const r = await auditClaim({ claim, url, quote });
          audit("mcp.audit.completed", { runId, client, verdict: r.verdict, costUsd: Number(r.costUsd.toFixed(4)) });
          return text(`Verdict: ${r.verdict.replace("_", " ")}\nSource: ${r.url} (${r.source_status})\nQuote found: ${r.quote_found ? "yes" : "no"}\n\n${r.note}`);
        } catch (err) {
          return failure(`Audit failed: ${publicErrorMessage(err, `mcp audit ${runId}`)}`);
        }
      },
    );

    server.registerTool(
      "describe_pipeline",
      {
        title: "Describe the research pipeline",
        description: "The stages, their models, and the depth settings.",
        inputSchema: z.object({}),
      },
      async () =>
        text(
          [
            `Planner (${PLANNER_MODEL}): decomposes the question into independent sub-questions with objectives, source guidance and boundaries.`,
            `Researchers (${RESEARCHER_MODELS.join(", ")}): one per sub-question, in parallel, with web search and a page-fetch tool; every claim carries a verbatim quote and URL.`,
            `Auditors (${AUDITOR_MODEL}): one per source, in parallel; the page is re-fetched and each claim graded supported / partially supported / unsupported / contradicted / source unavailable.`,
            `Writer (${WRITER_MODEL}): composes the report from verified claims only, with numbered citations; a references list and verification ledger are appended.`,
            `Depths: quick (2-3 sub-questions, 3 searches each), standard (3-4, 5 searches), deep (4-6, 7 searches).`,
          ].join("\n"),
        ),
    );
  },
  { serverInfo: { name: "dossier", version: "1.0.0" }, verboseLogs: false },
);

const requiredToken = process.env.MCP_AUTH_TOKEN;

const verifyToken = async (_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> => {
  if (!tokenMatches(bearerToken, requiredToken)) return undefined;
  return { token: bearerToken as string, scopes: ["research"], clientId: "token-holder" };
};

const exported = requiredToken ? withMcpAuth(handler, verifyToken, { required: true, requiredScopes: ["research"] }) : handler;

export { exported as GET, exported as POST, exported as DELETE };
