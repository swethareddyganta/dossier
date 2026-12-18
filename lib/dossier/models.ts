import { providerName } from "@/lib/llm";
import type { Depth } from "./schemas";

export { addUsage, emptyUsage, estimateCostUsd, type Usage } from "@/lib/llm";

/**
 * Model roles. Defaults depend on the provider; each is overridable by environment.
 *
 * Groq: only the gpt-oss models have the built-in search tool. Researchers run on
 * gpt-oss-20b so that their search-heavy requests use a different per-minute token
 * bucket from the planner and writer on gpt-oss-120b (each model has its own
 * bucket). Auditors read page text we fetched ourselves and only need strict JSON,
 * so they use qwen3.8 and a third bucket. On the Developer plan, set
 * DOSSIER_RESEARCHER_MODELS=openai/gpt-oss-120b,openai/gpt-oss-20b for depth.
 */
const DEFAULTS = {
  groq: {
    planner: "openai/gpt-oss-120b",
    researchers: ["openai/gpt-oss-20b"],
    auditor: "qwen/qwen3.8-27b",
    writer: "openai/gpt-oss-120b",
  },
  anthropic: {
    planner: "claude-opus-5-5",
    researchers: ["claude-sonnet-5-5"],
    auditor: "claude-sonnet-5-5",
    writer: "claude-opus-5-5",
  },
} as const;

const d = DEFAULTS[providerName()];
export const PLANNER_MODEL = process.env.DOSSIER_PLANNER_MODEL ?? d.planner;
export const RESEARCHER_MODELS: string[] = (process.env.DOSSIER_RESEARCHER_MODELS ?? process.env.DOSSIER_RESEARCHER_MODEL ?? d.researchers.join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
export const AUDITOR_MODEL = process.env.DOSSIER_AUDITOR_MODEL ?? d.auditor;
export const WRITER_MODEL = process.env.DOSSIER_WRITER_MODEL ?? d.writer;

export function researcherModel(index: number): string {
  return RESEARCHER_MODELS[index % RESEARCHER_MODELS.length];
}

/** Caps per depth. Groq's free tier is paced per minute, so the small depths are small on purpose. */
export function runCaps(depth: Depth): { maxSources: number; maxClaims: number; pageChars: number } {
  const groq = providerName() === "groq";
  switch (depth) {
    case "quick":
      return { maxSources: groq ? 4 : 6, maxClaims: 12, pageChars: groq ? 6_000 : 12_000 };
    case "standard":
      return { maxSources: groq ? 8 : 10, maxClaims: 24, pageChars: groq ? 8_000 : 12_000 };
    default:
      return { maxSources: 14, maxClaims: 40, pageChars: 12_000 };
  }
}
