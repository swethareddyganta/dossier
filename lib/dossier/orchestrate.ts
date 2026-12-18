import { maxConcurrency, providerName } from "@/lib/llm";
import { InputError, publicErrorMessage } from "@/lib/security/request";
import { fetchPageText } from "@/lib/web/fetch-page";
import { asFatalError, fetchPageTool, runStructured, runStructuredAgent, runTextAgent } from "./agents";
import type { AuditStats, DossierResult, ResearchEvent } from "./events";
import { assembleMarkdown, computeStats, domainOf, fallbackReport, normalizeUrl, validateCitations } from "./markdown";
import { addUsage, AUDITOR_MODEL, emptyUsage, estimateCostUsd, PLANNER_MODEL, researcherModel, RESEARCHER_MODELS, runCaps, WRITER_MODEL, type Usage } from "./models";
import { auditorPrompt, auditorUserMessage, plannerPrompt, researcherPrompt, writerPrompt, writerUserMessage } from "./prompts";
import { AuditReport, DEPTH_LIMITS, Plan, ResearchReport, type AuditedClaim, type Depth, type Source } from "./schemas";

export type ResearchOptions = {
  depth?: Depth;
  signal?: AbortSignal;
  onEvent?: (event: ResearchEvent) => void;
  /** Wall-clock budget; Vercel Hobby functions stop at 300s. */
  budgetMs?: number;
};

export async function runResearch(questionRaw: string, options: ResearchOptions = {}): Promise<DossierResult> {
  const question = questionRaw.trim().replace(/\s+/g, " ");
  if (question.length < 8) throw new InputError("Ask a fuller question (at least a few words).");
  if (question.length > 500) throw new InputError("Questions are limited to 500 characters.");

  const started = Date.now();
  const at = () => Date.now() - started;
  const emit = options.onEvent ?? (() => {});
  const depth = options.depth ?? "standard";
  const limits = DEPTH_LIMITS[depth];
  const caps = runCaps(depth);
  const budgetMs = options.budgetMs ?? 285_000;
  const signal = options.signal ?? new AbortController().signal;
  const models = { planner: PLANNER_MODEL, researcher: RESEARCHER_MODELS.join(" + "), auditor: AUDITOR_MODEL, writer: WRITER_MODEL };
  const withTimeout = (ms: number) => AbortSignal.any([signal, AbortSignal.timeout(Math.max(5_000, ms))]);

  emit({ type: "run_started", question, depth, models, at: at() });

  // 1. Plan
  let plan: Plan;
  let plannerUsage: Usage;
  try {
    const result = await runStructured({
      label: "Planner",
      model: PLANNER_MODEL,
      effort: "medium",
      system: { shared: plannerPrompt(depth), role: "" },
      user: `Question: ${question}`,
      schema: Plan,
      schemaName: "research_plan",
      maxTokens: 3_000,
      signal: withTimeout(Math.min(100_000, Math.floor(budgetMs * 0.33))),
    });
    plan = normalisePlan(result.output, limits.subquestions[1]);
    plannerUsage = result.usage;
  } catch (err) {
    throw asFatalError(err) ?? err;
  }
  emit({ type: "plan_ready", plan, usage: plannerUsage, at: at() });

  // 2. Researchers, through a pool sized for the provider's rate limits.
  //    On Groq the built-in search runs its own loop server-side and mixing it with a
  //    function tool makes gpt-oss emit malformed calls, so researchers get search only;
  //    the auditors fetch every cited page regardless.
  const hasFetch = providerName() !== "groq";
  const researchBudget = Math.min(175_000, Math.floor(budgetMs * 0.58));
  type ResearchOutcome = { id: string; report: ResearchReport | null; usage: Usage; error: string | null };
  const researchOutcomes = await runPool(
    plan.subquestions.map((sub, index) => async (): Promise<ResearchOutcome> => {
      const t0 = Date.now();
      const timeout = AbortSignal.timeout(researchBudget);
      const agentSignal = AbortSignal.any([signal, timeout]);
      emit({ type: "researcher_started", id: sub.id, at: at() });
      try {
        const result = await runStructuredAgent({
          label: `Researcher ${sub.id}`,
          model: researcherModel(index),
          effort: "medium",
          system: { shared: researcherPrompt(plan, sub, question, depth, { hasFetch }), role: "" },
          user: "Research your sub-question now. When you are done, respond with the JSON report only.",
          tools: hasFetch ? [fetchPageTool({ maxChars: caps.pageChars, signal: agentSignal })] : [],
          search: { maxSearches: limits.searches, maxFetches: hasFetch ? limits.fetches : 0 },
          schema: ResearchReport,
          schemaName: "research_report",
          maxTurns: hasFetch ? Math.max(3, limits.searches + limits.fetches) : 4,
          maxTokens: 3_500,
          signal: agentSignal,
          onSearch: (e) => {
            if (e.kind === "search") emit({ type: "researcher_search", id: sub.id, query: e.query, at: at() });
            else if (e.kind === "search_results") emit({ type: "researcher_results", id: sub.id, count: e.count, titles: e.results.map((r) => r.title), at: at() });
            else emit({ type: "researcher_fetch", id: sub.id, url: e.url, at: at() });
          },
        });
        const report = { ...result.output, claims: result.output.claims.slice(0, limits.claimsPerResearcher) };
        emit({ type: "researcher_done", id: sub.id, claims: report.claims.length, gaps: report.gaps.length, summary: report.summary, usage: result.usage, durationMs: Date.now() - t0, at: at() });
        return { id: sub.id, report, usage: result.usage, error: null };
      } catch (err) {
        const fatal = asFatalError(err);
        if (fatal) throw fatal;
        const error = timeout.aborted ? `timed out after ${Math.round(researchBudget / 1000)}s` : publicErrorMessage(err, "researcher");
        emit({ type: "researcher_failed", id: sub.id, error, durationMs: Date.now() - t0, at: at() });
        return { id: sub.id, report: null, usage: emptyUsage(), error };
      }
    }),
    maxConcurrency(),
  );
  const researcherUsage = researchOutcomes.reduce((acc, o) => addUsage(acc, o.usage), emptyUsage());
  if (researchOutcomes.every((o) => o.report === null)) {
    throw new InputError(`No researcher completed. First failure: ${researchOutcomes[0]?.error ?? "unknown"}`);
  }

  // 3. Collect claims and sources
  const sources: Source[] = [];
  const sourceByUrl = new Map<string, Source>();
  const claims: AuditedClaim[] = [];
  for (const o of researchOutcomes) {
    if (!o.report) continue;
    o.report.claims.forEach((raw, i) => {
      if (claims.length >= caps.maxClaims) return;
      const url = normalizeUrl(raw.source_url);
      if (!/^https?:\/\//i.test(url)) return;
      let source = sourceByUrl.get(url);
      if (!source) {
        if (sources.length >= caps.maxSources) return;
        source = { index: sources.length + 1, url, title: raw.source_title.trim() || domainOf(url), domain: domainOf(url), type: raw.source_type, published: raw.published, claims: 0, status: "pending" };
        sources.push(source);
        sourceByUrl.set(url, source);
      }
      source.claims++;
      claims.push({ ...raw, source_url: url, id: `${o.id}-c${i + 1}`, subquestion_id: o.id, source_index: source.index, verdict: "unsupported", audit_note: "", quote_found: false });
    });
  }
  const gaps = researchOutcomes.flatMap((o) => o.report?.gaps ?? []);
  emit({ type: "audit_started", claims: claims.length, sources, at: at() });

  // 4. Audit each source: fetch the page ourselves, then one structured call per source.
  const auditBudget = Math.min(90_000, Math.max(20_000, Math.floor((budgetMs - at()) * 0.4)));
  let auditorUsage = emptyUsage();
  await runPool(
    sources.map((source) => async () => {
      const mine = claims.filter((c) => c.source_index === source.index);
      const timeout = AbortSignal.timeout(auditBudget);
      const auditSignal = AbortSignal.any([signal, timeout]);
      const markUnavailable = (note: string) => {
        source.status = "unavailable";
        for (const c of mine) {
          c.verdict = "source_unavailable";
          c.audit_note = note;
        }
      };
      try {
        let page;
        try {
          page = await fetchPageText(source.url, { maxChars: caps.pageChars, timeoutMs: 20_000, signal: auditSignal });
        } catch (err) {
          markUnavailable(`The source could not be fetched: ${err instanceof Error ? err.message : String(err)}.`);
          emit({ type: "audit_source_done", sourceIndex: source.index, status: "unavailable", verdicts: mine.map((c) => ({ claim_id: c.id, verdict: c.verdict })), at: at() });
          return;
        }
        if (!source.title || source.title === source.domain) source.title = page.title ?? source.title;
        const result = await runStructured({
          label: `Auditor ${source.index}`,
          model: AUDITOR_MODEL,
          effort: "medium",
          system: { shared: auditorPrompt(), role: "" },
          user: auditorUserMessage(source.url, page.text, mine),
          schema: AuditReport,
          schemaName: "audit_report",
          maxTokens: 2_500,
          signal: auditSignal,
        });
        auditorUsage = addUsage(auditorUsage, result.usage);
        const byId = new Map(result.output.verdicts.map((v) => [v.claim_id, v]));
        for (const c of mine) {
          const v = byId.get(c.id);
          if (!v) {
            c.verdict = "unsupported";
            c.audit_note = "The auditor returned no verdict for this claim.";
          } else {
            c.verdict = v.verdict;
            c.audit_note = v.note;
            c.quote_found = v.quote_found;
          }
        }
        // The page counts as read unless the auditor found it was not the document at all.
        source.status = mine.every((c) => c.verdict === "source_unavailable") ? "unavailable" : "fetched";
      } catch (err) {
        const fatal = asFatalError(err);
        if (fatal) throw fatal;
        markUnavailable(timeout.aborted ? "The audit timed out before the source could be checked." : "The audit failed before the source could be checked.");
      }
      emit({ type: "audit_source_done", sourceIndex: source.index, status: source.status === "fetched" ? "fetched" : "unavailable", verdicts: mine.map((c) => ({ claim_id: c.id, verdict: c.verdict })), at: at() });
    }),
    maxConcurrency(),
  );
  const stats = computeStats(claims);
  emit({ type: "audit_done", claims, stats, usage: auditorUsage, at: at() });

  // 5. Write
  const verified = claims.filter((c) => c.verdict === "supported" || c.verdict === "partially_supported");
  const rejected = claims.filter((c) => !(c.verdict === "supported" || c.verdict === "partially_supported"));
  const validIndices = new Set(verified.map((c) => c.source_index));
  const remaining = budgetMs - at();
  let report: string;
  let writerUsage = emptyUsage();
  let degraded = false;
  const writerStart = Date.now();
  emit({ type: "writer_started", at: at() });
  if (remaining > 30_000 && verified.length > 0) {
    try {
      const result = await runTextAgent({
        label: "Writer",
        model: WRITER_MODEL,
        effort: "high",
        system: { shared: writerPrompt(), role: "" },
        user: writerUserMessage({ question, plan, verified, rejected, sources: sources.filter((s) => validIndices.has(s.index)), gaps }),
        maxTokens: 3_500,
        signal: withTimeout(remaining - 5_000),
        onText: (text) => emit({ type: "writer_delta", text }),
      });
      writerUsage = result.usage;
      if (result.text.replace(/\s+/g, " ").length < 200) {
        throw new Error("Writer returned an empty or truncated report");
      }
      report = result.text;
    } catch (err) {
      if (signal.aborted) throw err;
      const fatal = asFatalError(err);
      if (fatal) throw fatal;
      degraded = true;
      report = fallbackReport(question, plan.subquestions, verified);
    }
  } else {
    degraded = true;
    report = fallbackReport(question, plan.subquestions, verified);
  }
  const cleaned = validateCitations(report, validIndices);
  emit({ type: "writer_done", usage: writerUsage, durationMs: Date.now() - writerStart, degraded, at: at() });

  // 6. Totals
  const total = [plannerUsage, researcherUsage, auditorUsage, writerUsage].reduce((acc, u) => addUsage(acc, u), emptyUsage());
  const costUsd =
    estimateCostUsd(PLANNER_MODEL, plannerUsage) +
    estimateCostUsd(RESEARCHER_MODELS[0], researcherUsage) +
    estimateCostUsd(AUDITOR_MODEL, auditorUsage) +
    estimateCostUsd(WRITER_MODEL, writerUsage);
  const base: Omit<DossierResult, "markdown"> = {
    question,
    depth,
    plan,
    claims,
    sources,
    stats,
    report: cleaned.text,
    degraded,
    usage: { planner: plannerUsage, researchers: researcherUsage, auditors: auditorUsage, writer: writerUsage, total },
    costUsd,
    durationMs: at(),
    models,
  };
  const result: DossierResult = { ...base, markdown: assembleMarkdown(base) };
  emit({ type: "done", result, at: at() });
  return result;
}

/** Stand-alone audit of one claim against one page; also exposed as an MCP tool. */
export async function auditClaim(args: { claim: string; url: string; quote?: string; signal?: AbortSignal }) {
  const url = normalizeUrl(args.url);
  if (!/^https?:\/\//i.test(url)) throw new InputError("The source must be an http(s) URL.");
  if (args.claim.trim().length < 5) throw new InputError("Give the claim to check.");
  const signal = AbortSignal.any([args.signal ?? new AbortController().signal, AbortSignal.timeout(90_000)]);
  const page = await fetchPageText(url, { maxChars: 12_000, timeoutMs: 20_000, signal });
  const result = await runStructured({
    label: "Auditor",
    model: AUDITOR_MODEL,
    effort: "medium",
    system: { shared: auditorPrompt(), role: "" },
    user: auditorUserMessage(url, page.text, [{ id: "c1", claim: args.claim.trim(), evidence_quote: args.quote?.trim() || "(no quote given; judge the claim against the page)" }]),
    schema: AuditReport,
    schemaName: "audit_report",
    maxTokens: 2_000,
    signal,
  });
  const v = result.output.verdicts[0];
  return {
    url,
    title: page.title,
    source_status: v?.verdict === "source_unavailable" ? ("unavailable" as const) : ("fetched" as const),
    verdict: v?.verdict ?? "unsupported",
    note: v?.note ?? "The auditor returned no verdict.",
    quote_found: v?.quote_found ?? false,
    usage: result.usage,
    costUsd: estimateCostUsd(AUDITOR_MODEL, result.usage),
  };
}

function normalisePlan(plan: Plan, maxSubquestions: number): Plan {
  const seen = new Set<string>();
  const subquestions = plan.subquestions.slice(0, maxSubquestions).map((s, i) => {
    let id = (s.id || `q${i + 1}`).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `q${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    return { ...s, id };
  });
  return { ...plan, subquestions };
}

async function runPool<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(Math.max(1, concurrency), tasks.length) }, async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  });
  await Promise.all(lanes);
  return results;
}

export type { AuditStats };
