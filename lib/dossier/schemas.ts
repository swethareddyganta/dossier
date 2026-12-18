import { z } from "zod";

/** Research depth controls how many sub-questions and searches a run may use. */
export const Depth = z.enum(["quick", "standard", "deep"]);
export type Depth = z.infer<typeof Depth>;

export const DEPTH_LIMITS: Record<Depth, { subquestions: [number, number]; searches: number; fetches: number; claimsPerResearcher: number }> = {
  quick: { subquestions: [2, 3], searches: 3, fetches: 2, claimsPerResearcher: 6 },
  standard: { subquestions: [3, 4], searches: 5, fetches: 3, claimsPerResearcher: 8 },
  deep: { subquestions: [4, 6], searches: 7, fetches: 4, claimsPerResearcher: 10 },
};

export const Plan = z.object({
  framing: z
    .string()
    .describe("Two or three sentences: what a complete, well-sourced answer to this question must establish, and what is out of scope."),
  subquestions: z.array(
    z.object({
      id: z.string().describe("Short slug, e.g. q1, q2."),
      question: z.string().describe("A single, searchable sub-question."),
      objective: z.string().describe("What the researcher must come back with (the deliverable), in one sentence."),
      search_guidance: z
        .string()
        .describe("Which kinds of sources to prefer and example query phrasings; name primary sources where they exist."),
      boundaries: z.string().describe("What this researcher must NOT cover because another sub-question owns it."),
    }),
  ),
});
export type Plan = z.infer<typeof Plan>;

export const SourceType = z.enum(["primary", "official", "academic", "news", "reference", "blog", "forum", "unknown"]);

export const RawClaim = z.object({
  claim: z.string().describe("One specific, checkable statement in your own words (a fact, figure, date, or finding)."),
  evidence_quote: z
    .string()
    .describe("A verbatim passage from the source, 10-60 words, that directly supports the claim. Copy it exactly."),
  source_url: z.string().describe("The exact URL the quote comes from."),
  source_title: z.string().describe("The page or document title."),
  source_type: SourceType,
  published: z.string().nullable().describe("Publication date if visible (YYYY-MM-DD or YYYY), else null."),
});
export type RawClaim = z.infer<typeof RawClaim>;

export const ResearchReport = z.object({
  claims: z.array(RawClaim),
  gaps: z.array(z.string()).describe("What you looked for and could not find or confirm (may be empty)."),
  summary: z.string().describe("Three to five sentences answering the sub-question from the claims above."),
});
export type ResearchReport = z.infer<typeof ResearchReport>;

export const Verdict = z.enum(["supported", "partially_supported", "unsupported", "contradicted", "source_unavailable"]);
export type Verdict = z.infer<typeof Verdict>;

export const AuditReport = z.object({
  source_status: z.enum(["fetched", "unavailable"]).describe("Whether the source could be read."),
  verdicts: z.array(
    z.object({
      claim_id: z.string(),
      verdict: Verdict,
      note: z
        .string()
        .describe("One or two sentences: what the source actually says relative to the claim, quoting it where the quote was wrong."),
      quote_found: z.boolean().describe("Whether the researcher's evidence quote appears in the source (allowing minor whitespace differences)."),
    }),
  ),
});
export type AuditReport = z.infer<typeof AuditReport>;

/** A claim after the audit, with its source index for citations. */
export type AuditedClaim = RawClaim & {
  id: string;
  subquestion_id: string;
  source_index: number;
  verdict: Verdict;
  audit_note: string;
  quote_found: boolean;
};

export type Source = {
  index: number;
  url: string;
  title: string;
  domain: string;
  type: z.infer<typeof SourceType>;
  published: string | null;
  claims: number;
  status: "fetched" | "unavailable" | "pending";
};
