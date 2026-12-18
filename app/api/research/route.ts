import { z } from "zod";
import { audit, newRunId } from "@/lib/audit";
import { runResearch } from "@/lib/dossier/orchestrate";
import { Depth } from "@/lib/dossier/schemas";
import { acquireRunSlot } from "@/lib/security/rate-limit";
import { clientHash, publicErrorMessage } from "@/lib/security/request";
import { sseResponse } from "@/lib/sse";

// A research run takes two to four minutes; Vercel Hobby allows up to 300s.
export const maxDuration = 300;

const Body = z.object({
  question: z.string().min(1).max(500),
  depth: Depth.optional(),
});

export async function POST(request: Request) {
  let parsed: z.infer<typeof Body>;
  try {
    parsed = Body.parse(await request.json());
  } catch {
    return Response.json({ error: "Send { question, depth?: 'quick' | 'standard' | 'deep' }. Questions are limited to 500 characters." }, { status: 400 });
  }

  const client = clientHash(request);
  const slot = acquireRunSlot(client);
  if (!slot.ok) {
    audit("research.rate_limited", { client, reason: slot.reason });
    return Response.json({ error: slot.reason }, { status: 429, headers: { "Retry-After": String(slot.retryAfterSec) } });
  }

  const runId = newRunId();
  const started = Date.now();
  audit("research.started", { runId, client, depth: parsed.depth ?? "standard", questionLength: parsed.question.length });

  return sseResponse(request, async (emit, signal) => {
    try {
      const result = await runResearch(parsed.question, {
        depth: parsed.depth,
        signal,
        budgetMs: 285_000,
        onEvent: (event) => emit(event.type, event),
      });
      audit("research.completed", {
        runId,
        client,
        depth: result.depth,
        subquestions: result.plan.subquestions.length,
        claims: result.stats,
        sources: result.sources.length,
        degraded: result.degraded,
        durationMs: result.durationMs,
        costUsd: Number(result.costUsd.toFixed(4)),
        tokens: result.usage.total,
      });
    } catch (err) {
      const message = publicErrorMessage(err, `research ${runId}`);
      audit("research.failed", { runId, client, durationMs: Date.now() - started, aborted: signal.aborted, message });
      emit("error", { message });
    } finally {
      slot.release();
    }
  });
}
