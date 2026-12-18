import type { AuditStats, DossierResult } from "./events";
import type { AuditedClaim, Source } from "./schemas";

/** Canonical form for grouping claims by source: no fragment, no tracking params, no trailing slash. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$|ref_)/i.test(key)) u.searchParams.delete(key);
    }
    u.hostname = u.hostname.toLowerCase();
    let s = u.toString();
    if (s.endsWith("/") && u.pathname !== "/") s = s.slice(0, -1);
    return s;
  } catch {
    return raw.trim();
  }
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Keeps only citations that point at a source with at least one verified claim. */
export function validateCitations(report: string, validIndices: Set<number>): { text: string; removed: number } {
  let removed = 0;
  const text = report.replace(/\[(\d{1,3})\]/g, (match, n: string) => {
    if (validIndices.has(Number(n))) return match;
    removed++;
    return "";
  });
  return { text: text.replace(/[ \t]+([.,;:])/g, "$1").replace(/ {2,}/g, " "), removed };
}

export function computeStats(claims: AuditedClaim[]): AuditStats {
  const stats: AuditStats = { supported: 0, partially_supported: 0, unsupported: 0, contradicted: 0, source_unavailable: 0, total: claims.length };
  for (const c of claims) stats[c.verdict]++;
  return stats;
}

const VERDICT_LABEL: Record<AuditedClaim["verdict"], string> = {
  supported: "supported",
  partially_supported: "partially supported",
  unsupported: "unsupported",
  contradicted: "contradicted",
  source_unavailable: "source unavailable",
};

/** Report + sources + verification ledger, ready to paste or save. */
export function assembleMarkdown(r: Omit<DossierResult, "markdown">): string {
  const lines: string[] = [r.report.trim(), ""];

  lines.push("## Sources", "");
  for (const s of r.sources) {
    const verified = r.claims.filter((c) => c.source_index === s.index && (c.verdict === "supported" || c.verdict === "partially_supported")).length;
    lines.push(`${s.index}. [${s.title}](${s.url}) — ${s.domain}${s.published ? `, ${s.published}` : ""} · ${verified}/${s.claims} claims verified${s.status === "unavailable" ? " · could not be fetched" : ""}`);
  }

  lines.push("", "## Verification", "");
  lines.push(
    `${r.stats.total} claims were gathered by ${r.plan.subquestions.length} researchers and re-checked against their sources by auditors: ${r.stats.supported} supported, ${r.stats.partially_supported} partially supported, ${r.stats.unsupported} unsupported, ${r.stats.contradicted} contradicted, ${r.stats.source_unavailable} unverifiable. Only supported and partially supported claims were used in the report.${r.degraded ? " The writer could not run in the time available, so the report above is an automatic assembly of verified claims." : ""}`,
  );
  const failed = r.claims.filter((c) => c.verdict !== "supported" && c.verdict !== "partially_supported");
  if (failed.length > 0) {
    lines.push("", "<details><summary>Claims that failed the audit</summary>", "");
    for (const c of failed) lines.push(`- ${c.claim} — *${VERDICT_LABEL[c.verdict]}* ([${c.source_index}]): ${c.audit_note}`);
    lines.push("", "</details>");
  }
  lines.push("", "---");
  lines.push(
    `<sub>Dossier · planner ${r.models.planner} · researchers ${r.models.researcher} · auditors ${r.models.auditor} · writer ${r.models.writer} · ${r.usage.total.web_search_requests} searches · ~$${r.costUsd.toFixed(2)} · ${Math.round(r.durationMs / 1000)}s</sub>`,
  );
  return lines.join("\n");
}

/** Used when the writer cannot run: a plain assembly of verified claims by sub-question. */
export function fallbackReport(question: string, subquestions: { id: string; question: string }[], verified: AuditedClaim[]): string {
  const lines = [`# ${question}`, "", "The writer did not complete in the time available. What follows is every verified claim, grouped by sub-question, with its source.", ""];
  for (const sub of subquestions) {
    const claims = verified.filter((c) => c.subquestion_id === sub.id);
    if (claims.length === 0) continue;
    lines.push(`## ${sub.question}`, "");
    for (const c of claims) lines.push(`- ${c.claim} [${c.source_index}]`);
    lines.push("");
  }
  if (verified.length === 0) lines.push("No claims survived verification.");
  return lines.join("\n");
}

export { VERDICT_LABEL };
export type { Source };
