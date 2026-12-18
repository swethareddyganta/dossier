"use client";

import Link from "next/link";
import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { AuditStats, DossierResult, ResearchEvent } from "@/lib/dossier/events";
import type { Depth } from "@/lib/dossier/schemas";
import { readSse } from "@/lib/sse";
import { DossierMark, GitHubMark } from "./brand";
import { Investigation, type SourceState, type SubState } from "./investigation";
import { Report } from "./report";

const EXAMPLES = [
  "What changed in the EU AI Act's obligations for general-purpose models in 2026, and when do they apply?",
  "How do the current Vercel function duration limits compare across Hobby, Pro and Enterprise plans?",
  "What is the evidence that multi-agent LLM systems outperform single agents on research tasks?",
];

const noopSubscribe = () => () => {};
function useOrigin(): string {
  return useSyncExternalStore(noopSubscribe, () => window.location.origin, () => "https://dossier.vercel.app");
}

type Phase = "idle" | "connecting" | "running" | "done" | "error";

type State = {
  phase: Phase;
  question: string;
  depth: Depth;
  framing: string | null;
  subs: SubState[];
  sources: SourceState[];
  auditPhase: "pending" | "running" | "done";
  stats: AuditStats | null;
  writerPhase: "pending" | "running" | "done";
  streaming: string;
  degraded: boolean;
  result: DossierResult | null;
  error: string | null;
  models: DossierResult["models"] | null;
  lastAt: number;
};

const initialState: State = {
  phase: "idle",
  question: "",
  depth: "standard",
  framing: null,
  subs: [],
  sources: [],
  auditPhase: "pending",
  stats: null,
  writerPhase: "pending",
  streaming: "",
  degraded: false,
  result: null,
  error: null,
  models: null,
  lastAt: 0,
};

type Action = { type: "connecting" } | { type: "event"; event: ResearchEvent } | { type: "fail"; message: string };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "connecting":
      return { ...initialState, phase: "connecting" };
    case "fail":
      return { ...state, phase: "error", error: action.message };
    case "event":
      return applyEvent(state, action.event);
  }
}

function sub(state: State, id: string, patch: (s: SubState) => SubState): State {
  return { ...state, subs: state.subs.map((s) => (s.id === id ? patch(s) : s)) };
}

function applyEvent(state: State, e: ResearchEvent): State {
  const next = "at" in e ? { ...state, lastAt: Math.max(state.lastAt, e.at) } : state;
  switch (e.type) {
    case "run_started":
      return { ...next, phase: "running", question: e.question, depth: e.depth, models: e.models };
    case "plan_ready":
      return {
        ...next,
        framing: e.plan.framing,
        subs: e.plan.subquestions.map((q) => ({ id: q.id, question: q.question, objective: q.objective, status: "queued", log: [], claims: null, durationMs: null })),
      };
    case "researcher_started":
      return sub(next, e.id, (s) => ({ ...s, status: "running", log: [...s.log, { kind: "note", text: "planning searches" }] }));
    case "researcher_search":
      return sub(next, e.id, (s) => ({ ...s, log: [...s.log, { kind: "search", text: e.query }] }));
    case "researcher_results":
      return sub(next, e.id, (s) => ({ ...s, log: [...s.log, { kind: "results", text: `${e.count} results${e.titles[0] ? `: ${e.titles[0]}` : ""}` }] }));
    case "researcher_fetch":
      return sub(next, e.id, (s) => ({ ...s, log: [...s.log, { kind: "fetch", text: e.url.replace(/^https?:\/\//, "") }] }));
    case "researcher_done":
      return sub(next, e.id, (s) => ({ ...s, status: "done", claims: e.claims, durationMs: e.durationMs, log: [...s.log, { kind: "note", text: e.summary }] }));
    case "researcher_failed":
      return sub(next, e.id, (s) => ({ ...s, status: "failed", durationMs: e.durationMs, log: [...s.log, { kind: "error", text: e.error }] }));
    case "audit_started":
      return { ...next, auditPhase: "running", sources: e.sources.map((s) => ({ ...s, verdicts: [] })) };
    case "audit_source_done":
      return { ...next, sources: next.sources.map((s) => (s.index === e.sourceIndex ? { ...s, status: e.status, verdicts: e.verdicts.map((v) => v.verdict) } : s)) };
    case "audit_done":
      return { ...next, auditPhase: "done", stats: e.stats };
    case "writer_started":
      return { ...next, writerPhase: "running", streaming: "" };
    case "writer_delta":
      return { ...state, streaming: state.streaming + e.text };
    case "writer_done":
      return { ...next, writerPhase: "done", degraded: e.degraded };
    case "done":
      return { ...next, phase: "done", result: e.result };
    case "error":
      return { ...next, phase: "error", error: e.message };
  }
}

export function DossierApp() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [question, setQuestion] = useState("");
  const [depth, setDepth] = useState<Depth>("standard");
  const [elapsed, setElapsed] = useState(0);
  const [hasRecording, setHasRecording] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const origin = useOrigin();
  const abortRef = useRef<AbortController | null>(null);
  const startRef = useRef(0);
  const running = state.phase === "connecting" || state.phase === "running";

  // A recorded run (public/demo/run.json) makes the demo usable without spending model quota.
  useEffect(() => {
    let cancelled = false;
    fetch("/demo/run.json", { method: "HEAD" })
      .then((res) => {
        if (!cancelled && res.ok) setHasRecording(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setElapsed(Date.now() - startRef.current), 500);
    return () => clearInterval(t);
  }, [running]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const research = useCallback(
    async (q: string, d: Depth) => {
      if (!q.trim()) return;
      stop();
      const controller = new AbortController();
      abortRef.current = controller;
      startRef.current = Date.now();
      setElapsed(0);
      dispatch({ type: "connecting" });
      try {
        const res = await fetch("/api/research", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: q, depth: d }),
          signal: controller.signal,
        });
        if (!res.ok) {
          const raw = await res.text();
          let message = raw;
          try {
            message = (JSON.parse(raw) as { error?: string }).error ?? raw;
          } catch {
            /* plain text */
          }
          dispatch({ type: "fail", message: message || `Request failed (${res.status})` });
          return;
        }
        for await (const { event, data } of readSse(res)) {
          if (event === "error") {
            dispatch({ type: "fail", message: (data as { message?: string }).message ?? "The research run failed." });
            return;
          }
          dispatch({ type: "event", event: data as ResearchEvent });
        }
      } catch (err) {
        dispatch({ type: "fail", message: controller.signal.aborted ? "Research stopped." : err instanceof Error ? err.message : "Connection lost." });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [stop],
  );

  /** Plays a recorded event log at up to 8x, capping long pauses, through the same reducer as a live run. */
  const replay = async () => {
    stop();
    const controller = new AbortController();
    abortRef.current = controller;
    setReplaying(true);
    startRef.current = Date.now();
    setElapsed(0);
    dispatch({ type: "connecting" });
    try {
      const res = await fetch("/demo/run.json", { signal: controller.signal });
      if (!res.ok) throw new Error("No recording is available.");
      const data = (await res.json()) as { events: { t: number; event: ResearchEvent }[] };
      let last = 0;
      for (const { t, event } of data.events) {
        if (controller.signal.aborted) return;
        const gap = Math.min(1_500, Math.max(0, (t - last) / 8));
        last = t;
        await new Promise((r) => setTimeout(r, gap));
        if (controller.signal.aborted) return;
        if (event.type === "run_started") {
          setQuestion(event.question);
          setDepth(event.depth);
        }
        dispatch({ type: "event", event });
      }
    } catch (err) {
      if (!controller.signal.aborted) dispatch({ type: "fail", message: err instanceof Error ? err.message : "Replay failed." });
    } finally {
      setReplaying(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const nowMs = state.result ? state.result.durationMs : Math.max(elapsed, state.lastAt);

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-[1240px] flex-col px-4 pb-20 pt-5 sm:px-6 lg:px-8">
      <header className="flex items-center justify-between gap-6 border-b border-line pb-4">
        <Link href="/" className="flex items-center gap-2.5 text-accent">
          <DossierMark size={24} />
          <span className="text-[15px] font-semibold tracking-tight text-ink">Dossier</span>
        </Link>
        <nav className="flex items-center gap-5 text-sm text-muted">
          <a className="hover:text-ink" href="#mcp">
            MCP server
          </a>
          <a className="inline-flex items-center gap-1.5 hover:text-ink" href="https://github.com/swethareddyganta/dossier" target="_blank" rel="noreferrer">
            <GitHubMark /> Source
          </a>
        </nav>
      </header>

      <section className="mt-10 max-w-[46rem]">
        <h1 className="font-serif text-[2rem] font-medium leading-[1.15] tracking-[-0.01em] sm:text-[2.5rem]">
          Research that shows its receipts: every claim is re-checked against its source before it reaches the report.
        </h1>
        <p className="mt-4 max-w-[62ch] text-[15px] leading-relaxed text-muted">
          A planner splits the question into independent briefs. Researchers work them in parallel with web search. Auditors
          re-open every cited page and grade each claim. The writer only gets what survived.
        </p>
      </section>

      <form
        className="mt-7"
        onSubmit={(e) => {
          e.preventDefault();
          void research(question, depth);
        }}
      >
        <label className="sr-only" htmlFor="question">
          Question
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
          <textarea
            id="question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void research(question, depth);
              }
            }}
            placeholder="What do you need to know, and as of when?"
            rows={2}
            maxLength={500}
            className="min-h-[3.25rem] flex-1 resize-none rounded-md border border-line-strong bg-surface px-4 py-3 font-serif text-[1.05rem] leading-snug placeholder:text-muted/70"
            disabled={running}
            required
          />
          <div className="flex items-stretch gap-2">
            <div role="radiogroup" aria-label="Depth" className="flex overflow-hidden rounded-md border border-line-strong bg-surface text-sm">
              {(["quick", "standard", "deep"] as Depth[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={depth === d}
                  onClick={() => setDepth(d)}
                  disabled={running}
                  className={`px-3 capitalize ${depth === d ? "bg-surface-2 font-medium text-ink" : "text-muted hover:text-ink"}`}
                >
                  {d}
                </button>
              ))}
            </div>
            {running ? (
              <button type="button" onClick={stop} className="rounded-md border border-line-strong bg-surface px-5 text-sm font-medium hover:bg-surface-2">
                Stop
              </button>
            ) : (
              <button type="submit" className="rounded-md bg-accent-fill px-5 text-sm font-medium text-accent-ink hover:brightness-110">
                Research
              </button>
            )}
          </div>
        </div>
        {!running && state.phase === "idle" && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">
            {hasRecording && (
              <button type="button" onClick={() => void replay()} className="rounded-sm border border-dashed border-line-strong bg-surface px-2 py-1 text-[12px] text-ink hover:border-accent">
                Watch a recorded run (no model calls)
              </button>
            )}
            <span>Try:</span>
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => {
                  setQuestion(ex);
                  void research(ex, depth);
                }}
                className="max-w-full truncate rounded-sm border border-line bg-surface px-2 py-1 text-left text-[12px] text-ink hover:border-line-strong"
                title={ex}
              >
                {ex}
              </button>
            ))}
          </div>
        )}
        <p className="mt-2 text-xs text-muted">
          {depth === "quick" && "Quick: 2–3 briefs, 3 searches each, about a minute."}
          {depth === "standard" && "Standard: 3–4 briefs, 5 searches each, two to three minutes."}
          {depth === "deep" && "Deep: 4–6 briefs, 7 searches each, up to four minutes."}
        </p>
      </form>

      {state.phase === "error" && (
        <div role="alert" className="mt-6 rounded-md border border-line bg-surface px-4 py-3 text-sm" style={{ boxShadow: "inset 4px 0 0 var(--v-contradicted)" }}>
          <span className="font-medium">The research run did not complete.</span> {state.error}
        </div>
      )}

      {state.phase !== "idle" && state.phase !== "error" && (
        <div className="mt-8 grid gap-8 lg:grid-cols-[340px_minmax(0,1fr)]">
          <aside>
            <div className="border-b border-line pb-4">
              <div className="text-xs text-muted">
                {state.depth} research
                {replaying && <span className="ml-2 rounded-sm border border-line-strong px-1.5 py-0.5 text-[10px] uppercase tracking-wide">replay</span>}
              </div>
              <div className="mt-1 font-serif text-[17px] leading-snug">{state.question}</div>
            </div>
            <div className="mt-4">
              <Investigation framing={state.framing} subs={state.subs} sources={state.sources} auditPhase={state.auditPhase} writerPhase={state.writerPhase} degraded={state.degraded} />
            </div>
            <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line pt-4 font-mono text-[11px] text-muted">
              <dt>elapsed</dt>
              <dd className="text-ink">{fmtSec(nowMs)}</dd>
              <dt>cost</dt>
              <dd className="text-ink">{state.result ? `$${state.result.costUsd.toFixed(2)}` : "—"}</dd>
              {state.models && (
                <>
                  <dt>planner</dt>
                  <dd className="truncate text-ink">{state.models.planner}</dd>
                  <dt>researchers</dt>
                  <dd className="truncate text-ink">{state.models.researcher}</dd>
                  <dt>auditors</dt>
                  <dd className="truncate text-ink">{state.models.auditor}</dd>
                  <dt>writer</dt>
                  <dd className="truncate text-ink">{state.models.writer}</dd>
                </>
              )}
            </dl>
          </aside>
          <Report phase={state.phase === "done" ? "done" : state.phase === "connecting" ? "connecting" : "running"} streaming={state.streaming} writerRunning={state.writerPhase === "running"} result={state.result} stats={state.stats} />
        </div>
      )}

      {state.phase === "idle" && (
        <section className="mt-12 grid gap-8 border-t border-line pt-8 text-sm sm:grid-cols-4">
          <Step n="1" title="Plan">
            The question becomes independent briefs: an objective, where to look, and what to leave to the others.
          </Step>
          <Step n="2" title="Research in parallel">
            One researcher per brief, with web search and page fetches. Each claim needs a verbatim quote and the exact URL.
          </Step>
          <Step n="3" title="Audit every claim">
            One auditor per source re-opens the page and grades each claim: supported, partial, unsupported, contradicted.
          </Step>
          <Step n="4" title="Write from what survived">
            The report cites only verified claims by number. What failed the audit is listed, not hidden.
          </Step>
        </section>
      )}

      <section id="mcp" className="mt-14 border-t border-line pt-6 text-sm">
        <h2 className="font-semibold">Use it from a coding agent</h2>
        <p className="mt-1 max-w-[62ch] leading-relaxed text-muted">
          Dossier is also a remote MCP server. Tools:
          <code className="mx-1 rounded-sm border border-line bg-surface-2 px-1 font-mono text-xs">research</code>
          <code className="mx-1 rounded-sm border border-line bg-surface-2 px-1 font-mono text-xs">audit_claim</code>
          <code className="mx-1 rounded-sm border border-line bg-surface-2 px-1 font-mono text-xs">describe_pipeline</code>
          . <code className="font-mono text-xs">audit_claim</code> checks a single citation on its own, which is useful before an agent relies on one.
        </p>
        <pre className="mt-3 max-w-[62rem] overflow-x-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed">{`claude mcp add --transport http dossier ${origin}/api/mcp`}</pre>
      </section>

      <footer className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-xs text-muted">
        <span>
          Built by{" "}
          <a href="https://swethareddyganta.com" className="text-ink underline-offset-4 hover:underline" target="_blank" rel="noreferrer">
            Swetha Reddy Ganta
          </a>{" "}
          with open models on Groq (Claude is one setting away), Next.js and the Model Context Protocol.
        </span>
        <span>Reports are not stored. Runs are rate limited.</span>
      </footer>
    </div>
  );
}

function Step({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[1.75rem_1fr] gap-x-2">
      <span className="font-mono text-xs text-muted">{n}</span>
      <div>
        <h2 className="font-medium">{title}</h2>
        <p className="mt-1 max-w-[36ch] leading-relaxed text-muted">{children}</p>
      </div>
    </div>
  );
}

function fmtSec(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}
