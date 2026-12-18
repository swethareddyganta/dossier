"use client";

import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AuditStats, DossierResult } from "@/lib/dossier/events";
import type { AuditedClaim, Verdict } from "@/lib/dossier/schemas";
import { VERDICT_COLOR } from "./investigation";

type Props = {
  phase: "idle" | "connecting" | "running" | "done";
  streaming: string;
  writerRunning: boolean;
  result: DossierResult | null;
  stats: AuditStats | null;
};

const VERDICT_LABEL: Record<Verdict, string> = {
  supported: "supported",
  partially_supported: "partially supported",
  unsupported: "unsupported",
  contradicted: "contradicted",
  source_unavailable: "unavailable",
};
const ORDER: Verdict[] = ["supported", "partially_supported", "unsupported", "contradicted", "source_unavailable"];

export function Report({ phase, streaming, writerRunning, result, stats }: Props) {
  const [copied, setCopied] = useState(false);
  const [ledgerFilter, setLedgerFilter] = useState<Verdict | null>(null);
  const text = result?.report ?? streaming;
  const rendered = useMemo(() => text.replace(/\[(\d{1,3})\]/g, "[$1](#src-$1)"), [text]);

  if (!text && !stats) {
    return (
      <section className="flex min-h-[320px] items-center justify-center rounded-md border border-dashed border-line-strong p-6 text-center text-sm text-muted" aria-live="polite">
        {phase === "connecting" && "Connecting…"}
        {phase === "running" && "The report streams in here once the claims have been audited. Research usually takes two to three minutes."}
      </section>
    );
  }

  const copy = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result.markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const download = () => {
    if (!result) return;
    const blob = new Blob([result.markdown], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dossier.md";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const claims = result?.claims ?? [];
  const shownClaims = ledgerFilter ? claims.filter((c) => c.verdict === ledgerFilter) : claims;
  const verifiedCount = stats ? stats.supported + stats.partially_supported : 0;

  return (
    <article className={`${result ? "settle " : ""}rounded-md border border-line bg-surface`}>
      {stats && (
        <header className="border-b border-line px-6 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="text-sm">
              <span className="font-medium">
                {verifiedCount} of {stats.total} claims verified against their sources
              </span>
              {result?.degraded && <span className="ml-3 text-v-partial">writer unavailable, claims assembled automatically</span>}
            </div>
            {result && (
              <div className="flex gap-2">
                <button type="button" onClick={copy} className="h-8 rounded border border-line-strong bg-surface px-3 text-xs font-medium hover:bg-surface-2">
                  {copied ? "Copied" : "Copy markdown"}
                </button>
                <button type="button" onClick={download} className="h-8 rounded border border-line-strong bg-surface px-3 text-xs font-medium hover:bg-surface-2">
                  Download
                </button>
              </div>
            )}
          </div>
          <div className="mt-3 flex h-2 w-full overflow-hidden rounded-sm bg-track" role="img" aria-label={ORDER.map((v) => `${stats[v]} ${VERDICT_LABEL[v]}`).join(", ")}>
            {ORDER.map((v) =>
              stats[v] > 0 ? <span key={v} style={{ width: `${(stats[v] / Math.max(1, stats.total)) * 100}%`, background: VERDICT_COLOR[v] }} /> : null,
            )}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            {ORDER.filter((v) => stats[v] > 0).map((v) => (
              <span key={v} className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: VERDICT_COLOR[v] }} />
                {stats[v]} {VERDICT_LABEL[v]}
              </span>
            ))}
          </div>
        </header>
      )}

      <div className="px-6 py-6 sm:px-8">
        <div className={`report ${writerRunning ? "caret" : ""}`}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) =>
                href?.startsWith("#src-") ? (
                  <sup className="cite">
                    <a href={href}>{children}</a>
                  </sup>
                ) : (
                  <a href={href} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                ),
            }}
          >
            {rendered}
          </ReactMarkdown>
        </div>
      </div>

      {result && (
        <>
          <section className="border-t border-line px-6 py-5 sm:px-8">
            <h2 className="text-sm font-semibold">Sources</h2>
            <ol className="mt-3 space-y-2 text-sm">
              {result.sources.map((s) => {
                const verified = claims.filter((c) => c.source_index === s.index && (c.verdict === "supported" || c.verdict === "partially_supported")).length;
                return (
                  <li key={s.index} id={`src-${s.index}`} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2">
                    <span className="font-mono text-xs text-muted">[{s.index}]</span>
                    <div className="min-w-0">
                      <a href={s.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                        {s.title}
                      </a>
                      <span className="ml-2 text-xs text-muted">
                        {s.domain}
                        {s.published ? ` · ${s.published}` : ""} · {verified}/{s.claims} claims verified{s.status === "unavailable" ? " · could not fetch" : ""}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          <details className="group border-t border-line px-6 py-4 sm:px-8">
            <summary className="cursor-pointer select-none text-sm font-semibold">Claims ledger ({claims.length})</summary>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <button type="button" onClick={() => setLedgerFilter(null)} className={`rounded-sm border px-2 py-0.5 ${ledgerFilter === null ? "border-accent text-accent" : "border-line text-muted hover:border-line-strong"}`}>
                all
              </button>
              {ORDER.filter((v) => stats && stats[v] > 0).map((v) => (
                <button key={v} type="button" onClick={() => setLedgerFilter(ledgerFilter === v ? null : v)} className={`rounded-sm border px-2 py-0.5 ${ledgerFilter === v ? "border-accent text-accent" : "border-line text-muted hover:border-line-strong"}`}>
                  {VERDICT_LABEL[v]} {stats?.[v]}
                </button>
              ))}
            </div>
            <ol className="mt-4 divide-y divide-line">
              {shownClaims.map((c) => (
                <ClaimRow key={c.id} c={c} />
              ))}
            </ol>
          </details>

          <footer className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-6 py-3 font-mono text-[11px] text-muted sm:px-8">
            <span>{result.usage.total.web_search_requests} searches</span>
            <span>{fmtTokens(result.usage.total.input_tokens + result.usage.total.cache_read_input_tokens + result.usage.total.cache_creation_input_tokens)} tokens in</span>
            <span>{fmtTokens(result.usage.total.output_tokens)} out</span>
            <span>~${result.costUsd.toFixed(2)}</span>
            <span>{Math.round(result.durationMs / 1000)}s</span>
          </footer>
        </>
      )}
    </article>
  );
}

function ClaimRow({ c }: { c: AuditedClaim }) {
  return (
    <li className="grid gap-1.5 py-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: VERDICT_COLOR[c.verdict] }}>
          {VERDICT_LABEL[c.verdict]}
        </span>
        <a href={`#src-${c.source_index}`} className="font-mono text-[11px] text-muted hover:text-accent">
          [{c.source_index}]
        </a>
        <span className="text-[11px] text-muted">{c.subquestion_id}</span>
      </div>
      <p className="leading-relaxed">{c.claim}</p>
      <blockquote className="border-l-2 border-line-strong pl-3 font-serif text-[13.5px] italic leading-relaxed text-muted">“{c.evidence_quote}”</blockquote>
      {c.audit_note && <p className="text-xs leading-relaxed text-muted">Audit: {c.audit_note}</p>}
    </li>
  );
}

function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
