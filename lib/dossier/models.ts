/**
 * Model roles and cost accounting.
 *
 * Planner and writer are the judgement-heavy roles and default to Opus; researchers
 * and auditors are narrow sub-agents on Sonnet. Each is overridable by environment.
 */
export const PLANNER_MODEL = process.env.DOSSIER_PLANNER_MODEL ?? "claude-opus-5-5";
export const RESEARCHER_MODEL = process.env.DOSSIER_RESEARCHER_MODEL ?? "claude-sonnet-5-5";
export const AUDITOR_MODEL = process.env.DOSSIER_AUDITOR_MODEL ?? "claude-sonnet-5-5";
export const WRITER_MODEL = process.env.DOSSIER_WRITER_MODEL ?? "claude-opus-5-5";

/** USD per million tokens; web search is billed per request on top. */
const PRICES: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
};
const WEB_SEARCH_USD_PER_REQUEST = 0.01;

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  web_search_requests: number;
};

export const emptyUsage = (): Usage => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  web_search_requests: 0,
});

type UsageLike = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
  web_search_requests?: number | null;
};

export function addUsage(total: Usage, part: UsageLike | null | undefined): Usage {
  if (!part) return total;
  return {
    input_tokens: total.input_tokens + (part.input_tokens ?? 0),
    output_tokens: total.output_tokens + (part.output_tokens ?? 0),
    cache_creation_input_tokens: total.cache_creation_input_tokens + (part.cache_creation_input_tokens ?? 0),
    cache_read_input_tokens: total.cache_read_input_tokens + (part.cache_read_input_tokens ?? 0),
    web_search_requests:
      total.web_search_requests + (part.web_search_requests ?? part.server_tool_use?.web_search_requests ?? 0),
  };
}

export function estimateCostUsd(model: string, usage: Usage): number {
  const price = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
  return (
    (usage.input_tokens * price.input +
      usage.output_tokens * price.output +
      usage.cache_creation_input_tokens * price.cacheWrite +
      usage.cache_read_input_tokens * price.cacheRead) /
      1_000_000 +
    usage.web_search_requests * WEB_SEARCH_USD_PER_REQUEST
  );
}
