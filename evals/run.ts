/**
 * Eval harness for the research pipeline.
 *
 *   npm run eval                          # all questions, standard depth
 *   npm run eval -- --only vercel-limits --depth quick
 *
 * Two kinds of measurement:
 *  1. Pipeline statistics that need no judge: claims gathered, share verified by
 *     the auditors, share dropped, sources, searches, cost and duration.
 *  2. An LLM-as-judge rubric on the final report, scored 0-1 per criterion with a
 *     one-line justification: factual consistency with the verified claims,
 *     citation accuracy, completeness against the planner's framing, source
 *     quality, and clarity.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { getClient } from "../lib/dossier/agents";
import { runResearch } from "../lib/dossier/orchestrate";
import type { Depth } from "../lib/dossier/schemas";

const here = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(here, "..", ".env.local"));

type Question = { id: string; shape: string; question: string };
const args = process.argv.slice(2);
const argValue = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const only = argValue("only");
const depth = (argValue("depth") ?? "standard") as Depth;
const JUDGE_MODEL = process.env.DOSSIER_JUDGE_MODEL ?? "claude-opus-5-5";

const questions: Question[] = JSON.parse(fs.readFileSync(path.join(here, "questions.json"), "utf8"));
const selected = only ? questions.filter((q) => q.id === only) : questions;
if (selected.length === 0) {
  console.error(`No question named ${only}. Known: ${questions.map((q) => q.id).join(", ")}`);
  process.exit(1);
}

const Rubric = z.object({
  factual_consistency: z.object({ score: z.number(), note: z.string() }).describe("Does the report state only what the verified claims support? 1 = every statement traceable, 0 = invented content."),
  citation_accuracy: z.object({ score: z.number(), note: z.string() }).describe("Does each [n] point to a source whose verified claims support that sentence?"),
  completeness: z.object({ score: z.number(), note: z.string() }).describe("Does the report cover what the framing says a complete answer must establish?"),
  source_quality: z.object({ score: z.number(), note: z.string() }).describe("Primary/official sources preferred over secondary; recency appropriate to the question."),
  clarity: z.object({ score: z.number(), note: z.string() }).describe("Answer-first, specific, no filler, honest about limits."),
  overall: z.number().describe("0-1 overall, weighting factual consistency and citation accuracy most."),
});

async function judge(result: Awaited<ReturnType<typeof runResearch>>) {
  const client = getClient();
  const verified = result.claims.filter((c) => c.verdict === "supported" || c.verdict === "partially_supported");
  const response = await client.beta.messages.parse({
    model: JUDGE_MODEL,
    max_tokens: 4000,
    output_config: { effort: "medium", format: betaZodOutputFormat(Rubric) },
    messages: [
      {
        role: "user",
        content: `Grade this research report. Be strict: a confident sentence without a traceable claim is a factual-consistency failure.

Question: ${result.question}
Framing (what a complete answer must establish): ${result.plan.framing}

Verified claims (the only facts the writer was allowed to use):
${verified.map((c) => `[${c.source_index}] (${c.verdict}) ${c.claim}`).join("\n")}

Sources:
${result.sources.map((s) => `[${s.index}] ${s.title} — ${s.domain} (${s.type}${s.published ? `, ${s.published}` : ""})`).join("\n")}

Report:
${result.report}

Respond with the JSON object only.`,
      },
    ],
  });
  if (!response.parsed_output) throw new Error("judge returned no structured output");
  return response.parsed_output;
}

type Row = {
  id: string;
  stats: Awaited<ReturnType<typeof runResearch>>["stats"];
  sources: number;
  searches: number;
  costUsd: number;
  durationMs: number;
  degraded: boolean;
  rubric: z.infer<typeof Rubric> | null;
};

async function main() {
  const rows: Row[] = [];
  for (const q of selected) {
    console.log(`\n== ${q.id} (${q.shape}): ${q.question}`);
    const t0 = Date.now();
    const result = await runResearch(q.question, {
      depth,
      budgetMs: 295_000,
      onEvent: (e) => {
        if (e.type === "plan_ready") console.log(`   plan: ${e.plan.subquestions.length} briefs`);
        if (e.type === "researcher_done") console.log(`   ${e.id}: ${e.claims} claims, ${e.gaps} gaps (${Math.round(e.durationMs / 1000)}s)`);
        if (e.type === "researcher_failed") console.log(`   ${e.id}: failed (${e.error})`);
        if (e.type === "audit_done") console.log(`   audit: ${e.stats.supported} supported, ${e.stats.partially_supported} partial, ${e.stats.unsupported} unsupported, ${e.stats.contradicted} contradicted, ${e.stats.source_unavailable} unavailable`);
        if (e.type === "writer_done") console.log(`   writer: ${e.degraded ? "degraded" : "ok"} (${Math.round(e.durationMs / 1000)}s)`);
      },
    });
    let rubric: Row["rubric"] = null;
    try {
      rubric = await judge(result);
      console.log(`   judge: overall ${rubric.overall.toFixed(2)} · factual ${rubric.factual_consistency.score.toFixed(2)} · citations ${rubric.citation_accuracy.score.toFixed(2)} · complete ${rubric.completeness.score.toFixed(2)} · sources ${rubric.source_quality.score.toFixed(2)} · clarity ${rubric.clarity.score.toFixed(2)}`);
    } catch (err) {
      console.log(`   judge failed: ${err instanceof Error ? err.message : err}`);
    }
    rows.push({ id: q.id, stats: result.stats, sources: result.sources.length, searches: result.usage.total.web_search_requests, costUsd: result.costUsd, durationMs: Date.now() - t0, degraded: result.degraded, rubric });
    const outDir = path.join(here, "results", "reports");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, `${q.id}.md`), result.markdown);
  }

  console.log("\n== Summary");
  console.log(pad("question", 22) + pad("claims", 8) + pad("verified", 10) + pad("sources", 9) + pad("searches", 10) + pad("cost", 8) + pad("time", 7) + "judge");
  for (const r of rows) {
    const verified = r.stats.supported + r.stats.partially_supported;
    console.log(
      pad(r.id, 22) +
        pad(String(r.stats.total), 8) +
        pad(`${verified}/${r.stats.total}`, 10) +
        pad(String(r.sources), 9) +
        pad(String(r.searches), 10) +
        pad(`$${r.costUsd.toFixed(2)}`, 8) +
        pad(`${Math.round(r.durationMs / 1000)}s`, 7) +
        (r.rubric ? r.rubric.overall.toFixed(2) : "-") +
        (r.degraded ? " (degraded)" : ""),
    );
  }

  const outDir = path.join(here, "results");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const payload = { ranAt: new Date().toISOString(), depth, judge: JUDGE_MODEL, rows };
  fs.writeFileSync(path.join(outDir, `${stamp}.json`), JSON.stringify(payload, null, 2));
  fs.writeFileSync(path.join(outDir, "latest.json"), JSON.stringify(payload, null, 2));
  console.log(`\nSaved evals/results/${stamp}.json and reports under evals/results/reports/`);
}

function pad(s: string, n: number): string {
  return s.length >= n ? s + " " : s + " ".repeat(n - s.length);
}

function loadDotEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
