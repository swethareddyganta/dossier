"use client";

import type { Source, Verdict } from "@/lib/dossier/schemas";

export type LogEntry = { kind: "search" | "results" | "fetch" | "note" | "error"; text: string };

export type SubState = {
  id: string;
  question: string;
  objective: string;
  status: "queued" | "running" | "done" | "failed";
  log: LogEntry[];
  claims: number | null;
  durationMs: number | null;
};

export type SourceState = Source & { verdicts: Verdict[] };

type Props = {
  framing: string | null;
  subs: SubState[];
  sources: SourceState[];
  auditPhase: "pending" | "running" | "done";
  writerPhase: "pending" | "running" | "done";
  degraded: boolean;
};

const VERDICT_COLOR: Record<Verdict, string> = {
  supported: "var(--v-supported)",
  partially_supported: "var(--v-partial)",
  unsupported: "var(--v-unsupported)",
  contradicted: "var(--v-contradicted)",
  source_unavailable: "var(--v-unavailable)",
};

/** The left-hand panel: the plan, each researcher's live log, then the audit by source. */
export function Investigation({ framing, subs, sources, auditPhase, writerPhase, degraded }: Props) {
  return (
    <div className="text-sm">
      <section>
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Plan</h2>
        <p className="mt-2 font-serif text-[15px] leading-relaxed">{framing ?? "Deciding what a complete answer must establish…"}</p>
      </section>

      <section className="mt-6">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Researchers</h2>
        <ol className="mt-3 space-y-4">
          {subs.length === 0 && <li className="text-muted">Waiting for the plan.</li>}
          {subs.map((s, i) => (
            <li key={s.id} className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-3">
              <Dot status={s.status} />
              <div className="min-w-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium leading-snug">
                    <span className="mr-1.5 font-mono text-[11px] text-muted">{i + 1}</span>
                    {s.question}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">
                    {s.status === "done" && `${s.claims} claim${s.claims === 1 ? "" : "s"}`}
                    {s.status === "failed" && "failed"}
                    {s.status === "queued" && "queued"}
                  </span>
                </div>
                <ul className="mt-1.5 space-y-0.5 font-mono text-[11.5px] leading-relaxed text-muted">
                  {s.log.slice(-5).map((entry, j) => (
                    <li key={j} className="flex gap-2">
                      <span className="w-3 shrink-0 text-center" aria-hidden>
                        {entry.kind === "search" ? "⌕" : entry.kind === "fetch" ? "↓" : entry.kind === "results" ? "·" : entry.kind === "error" ? "!" : "–"}
                      </span>
                      <span className="truncate" title={entry.text}>
                        {entry.text}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-6">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Audit</h2>
          <span className="font-mono text-[11px] text-muted">
            {auditPhase === "pending" && "after research"}
            {auditPhase === "running" && `${sources.filter((s) => s.status !== "pending").length}/${sources.length} sources checked`}
            {auditPhase === "done" && `${sources.length} source${sources.length === 1 ? "" : "s"}`}
          </span>
        </div>
        <ol className="mt-3 space-y-2">
          {sources.map((s) => (
            <li key={s.index} id={`src-${s.index}`} className="grid grid-cols-[1.6rem_minmax(0,1fr)] gap-x-2">
              <span className="font-mono text-[11px] text-muted">{s.index}</span>
              <div className="min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <a href={s.url} target="_blank" rel="noreferrer" className="truncate underline-offset-4 hover:underline" title={s.title}>
                    {s.title}
                  </a>
                  <span className="shrink-0 font-mono text-[11px] text-muted">{s.domain}</span>
                </div>
                <div className="mt-1 flex items-center gap-1" aria-label={`${s.claims} claims`}>
                  {s.verdicts.length === 0
                    ? Array.from({ length: s.claims }).map((_, i) => <span key={i} className="h-1.5 w-4 rounded-sm bg-track" />)
                    : s.verdicts.map((v, i) => <span key={i} className="h-1.5 w-4 rounded-sm" style={{ background: VERDICT_COLOR[v] }} title={v.replace("_", " ")} />)}
                  {s.status === "unavailable" && <span className="ml-1 text-[11px] text-muted">could not fetch</span>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-6 flex items-center gap-3">
        <Dot status={writerPhase === "running" ? "running" : writerPhase === "done" ? "done" : "queued"} />
        <span className="font-medium">Writer</span>
        <span className="font-mono text-[11px] text-muted">
          {writerPhase === "pending" && "after audit"}
          {writerPhase === "running" && "writing"}
          {writerPhase === "done" && (degraded ? "skipped, claims assembled" : "done")}
        </span>
      </section>
    </div>
  );
}

function Dot({ status }: { status: SubState["status"] }) {
  const cls = status === "running" ? "bg-accent-fill dot-live" : status === "done" ? "bg-v-supported" : status === "failed" ? "bg-v-contradicted" : "bg-line-strong";
  return <span aria-hidden className={`mt-1.5 inline-block h-2.5 w-2.5 rounded-full ${cls}`} />;
}

export { VERDICT_COLOR };
