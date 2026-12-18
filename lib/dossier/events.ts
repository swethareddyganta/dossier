import type { Usage } from "./models";
import type { AuditedClaim, Depth, Plan, Source, Verdict } from "./schemas";

export type ResearchEvent =
  | { type: "run_started"; question: string; depth: Depth; models: { planner: string; researcher: string; auditor: string; writer: string }; at: number }
  | { type: "plan_ready"; plan: Plan; usage: Usage; at: number }
  | { type: "researcher_started"; id: string; at: number }
  | { type: "researcher_search"; id: string; query: string; at: number }
  | { type: "researcher_results"; id: string; count: number; titles: string[]; at: number }
  | { type: "researcher_fetch"; id: string; url: string; at: number }
  | { type: "researcher_done"; id: string; claims: number; gaps: number; summary: string; usage: Usage; durationMs: number; at: number }
  | { type: "researcher_failed"; id: string; error: string; durationMs: number; at: number }
  | { type: "audit_started"; claims: number; sources: Source[]; at: number }
  | { type: "audit_source_done"; sourceIndex: number; status: "fetched" | "unavailable"; verdicts: { claim_id: string; verdict: Verdict }[]; at: number }
  | { type: "audit_done"; claims: AuditedClaim[]; stats: AuditStats; usage: Usage; at: number }
  | { type: "writer_started"; at: number }
  | { type: "writer_delta"; text: string }
  | { type: "writer_done"; usage: Usage; durationMs: number; degraded: boolean; at: number }
  | { type: "done"; result: DossierResult; at: number }
  | { type: "error"; message: string; at: number };

export type AuditStats = Record<Verdict, number> & { total: number };

export type DossierResult = {
  question: string;
  depth: Depth;
  plan: Plan;
  claims: AuditedClaim[];
  sources: Source[];
  stats: AuditStats;
  /** The writer's report (markdown, without references). */
  report: string;
  /** Report plus references and verification summary, ready to save or paste. */
  markdown: string;
  degraded: boolean;
  usage: { planner: Usage; researchers: Usage; auditors: Usage; writer: Usage; total: Usage };
  costUsd: number;
  durationMs: number;
  models: { planner: string; researcher: string; auditor: string; writer: string };
};
