import { z } from "zod";
import { getProvider, runStructuredWithTools, type AnyFunctionTool, type Effort, type SearchActivity, type StructuredOptions, type SystemPrompt, type TextOptions, type Usage } from "@/lib/llm";
import { fetchPageText } from "@/lib/web/fetch-page";

export { asFatalError } from "@/lib/llm";
export type { Effort, SearchActivity };

export type ResearchAgentOptions<T> = {
  label: string;
  model: string;
  effort: Effort;
  system: SystemPrompt;
  user: string;
  tools: AnyFunctionTool[];
  search?: { maxSearches: number; maxFetches: number };
  schema: z.ZodType<T>;
  schemaName: string;
  maxTurns: number;
  maxTokens: number;
  signal: AbortSignal;
  onSearch?: (activity: SearchActivity) => void;
  onTurn?: (info: { turn: number; toolCalls: string[]; note: string | null }) => void;
};

/** An agent with tools (built-in search and/or page fetch) that ends in a structured report. */
export function runStructuredAgent<T>(opts: ResearchAgentOptions<T>): Promise<{ output: T; usage: Usage; turns: number; repaired: boolean }> {
  return runStructuredWithTools(opts);
}

/** A single structured call with no tools (planner, auditors). */
export function runStructured<T>(opts: StructuredOptions<T>): Promise<{ output: T; usage: Usage }> {
  return getProvider().structured(opts);
}

/** Streamed prose (the writer). */
export function runTextAgent(opts: TextOptions): Promise<{ text: string; usage: Usage }> {
  return getProvider().text(opts);
}

const FetchInput = z.object({ url: z.string().describe("Absolute http(s) URL of the page to read.") });

/** Lets a researcher read the primary source behind a search result before quoting it. */
export function fetchPageTool(options: { maxChars: number; signal: AbortSignal; onFetch?: (url: string) => void }): AnyFunctionTool {
  const tool = {
    name: "fetch_page",
    description:
      "Fetch a public web page and return its readable text. Call it to read the primary source behind a search result before you quote it, or to get the exact wording of a claim. Returns up to a few thousand characters; PDFs and binaries are not readable.",
    inputSchema: FetchInput,
    run: async ({ url }: z.infer<typeof FetchInput>) => {
      options.onFetch?.(url);
      try {
        const page = await fetchPageText(url, { maxChars: options.maxChars, timeoutMs: 15_000, signal: options.signal });
        return `${page.title ? `Title: ${page.title}\n` : ""}URL: ${page.finalUrl}\n\n${page.text}`;
      } catch (err) {
        return `Error: could not read ${url}: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
  return tool;
}
