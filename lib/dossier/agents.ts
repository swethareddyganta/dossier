import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { addUsage, emptyUsage, type Usage } from "./models";

let client: Anthropic | null = null;

export function getClient(): Anthropic {
  if (client) return client;
  try {
    client = new Anthropic();
    return client;
  } catch (err) {
    throw new ConfigurationError(
      "Anthropic API key is not configured. Set ANTHROPIC_API_KEY in the environment (or in Vercel project settings).",
      { cause: err },
    );
  }
}

export class ConfigurationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ConfigurationError";
  }
}

export function asConfigurationError(err: unknown): ConfigurationError | null {
  if (err instanceof ConfigurationError) return err;
  if (err instanceof Anthropic.AuthenticationError) {
    return new ConfigurationError("The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.", { cause: err });
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new ConfigurationError("The Anthropic API key does not have access to the configured models.", { cause: err });
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new ConfigurationError(`A configured model was not found: ${err.message}`, { cause: err });
  }
  if (err instanceof Error && !(err instanceof Anthropic.APIError) && /authentication method/i.test(err.message)) {
    return new ConfigurationError(
      "Anthropic API key is not configured. Set ANTHROPIC_API_KEY in the environment (or in Vercel project settings).",
      { cause: err },
    );
  }
  return null;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** Server-side tools the SDK accepts as plain literals. */
export const webSearchTool = (maxUses: number) => ({ type: "web_search_20260209" as const, name: "web_search" as const, max_uses: maxUses });
export const webFetchTool = (maxUses: number) => ({
  type: "web_fetch_20260209" as const,
  name: "web_fetch" as const,
  max_uses: maxUses,
  max_content_tokens: 25_000,
});

export type ServerToolEvent =
  | { kind: "search"; query: string }
  | { kind: "search_results"; count: number; titles: string[] }
  | { kind: "fetch"; url: string };

export type StructuredRunOptions<T> = {
  label: string;
  model: string;
  effort: Effort;
  system: string;
  user: string;
  tools: Array<ReturnType<typeof webSearchTool> | ReturnType<typeof webFetchTool>>;
  schema: z.ZodType<T>;
  maxIterations: number;
  maxTokens: number;
  signal: AbortSignal;
  onServerTool?: (event: ServerToolEvent) => void;
};

export type RunResult<T> = { output: T; usage: Usage; turns: number; repaired: boolean };

/**
 * Runs an agent whose tools are server-side (web search, web fetch) and whose final
 * message is a structured object. Streams every turn so search queries and fetches
 * can be surfaced live; the SDK resumes `pause_turn` on its own.
 */
export async function runStructuredAgent<T>(opts: StructuredRunOptions<T>): Promise<RunResult<T>> {
  const anthropic = getClient();
  const format = betaZodOutputFormat(opts.schema);

  const runner = anthropic.beta.messages.toolRunner(
    {
      model: opts.model,
      max_tokens: opts.maxTokens,
      system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: opts.user }],
      tools: opts.tools,
      thinking: { type: "adaptive" },
      output_config: { effort: opts.effort, format },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      max_iterations: opts.maxIterations,
      stream: true,
      thread: false,
    },
    { signal: opts.signal },
  );

  let usage = emptyUsage();
  let last: Anthropic.Beta.BetaMessage | null = null;
  let turns = 0;

  for await (const messageStream of runner) {
    turns++;
    let pending: { index: number; name: string; json: string } | null = null;
    for await (const event of messageStream) {
      if (event.type === "content_block_start") {
        const block = event.content_block;
        if (block.type === "server_tool_use") {
          pending = { index: event.index, name: block.name, json: "" };
        } else if (block.type === "web_search_tool_result") {
          const content = block.content;
          if (Array.isArray(content)) {
            opts.onServerTool?.({
              kind: "search_results",
              count: content.length,
              titles: content.slice(0, 5).map((r) => (r.type === "web_search_result" ? r.title : "")).filter(Boolean),
            });
          }
        }
      } else if (event.type === "content_block_delta" && pending && event.index === pending.index && event.delta.type === "input_json_delta") {
        pending.json += event.delta.partial_json;
      } else if (event.type === "content_block_stop" && pending && event.index === pending.index) {
        try {
          const input = JSON.parse(pending.json || "{}") as { query?: string; url?: string };
          if (pending.name === "web_search" && input.query) opts.onServerTool?.({ kind: "search", query: input.query });
          if (pending.name === "web_fetch" && input.url) opts.onServerTool?.({ kind: "fetch", url: input.url });
        } catch {
          /* partial input; ignore */
        }
        pending = null;
      }
    }
    const message = await messageStream.finalMessage();
    usage = addUsage(usage, message.usage);
    last = message;
    if (message.stop_reason === "refusal") break;
  }

  if (!last) throw new Error(`${opts.label}: the model returned no response`);
  if (last.stop_reason === "refusal") {
    const why = last.stop_details?.type === "refusal" ? last.stop_details.explanation : null;
    throw new Error(`${opts.label}: the model declined this request${why ? ` (${why})` : ""}`);
  }
  if (last.stop_reason === "max_tokens") {
    throw new Error(`${opts.label}: output exceeded ${opts.maxTokens} tokens`);
  }

  const text = last.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();

  const direct = tryParse(text, opts.schema);
  if (direct.success) return { output: direct.data, usage, turns, repaired: false };

  const fixed = await anthropic.beta.messages.parse(
    {
      model: opts.model,
      max_tokens: opts.maxTokens,
      messages: [
        {
          role: "user",
          content: `Convert these notes into the required JSON object. Keep every item and detail; add nothing.\n\n${text}`,
        },
      ],
      output_config: { format, effort: "low" },
    },
    { signal: opts.signal },
  );
  usage = addUsage(usage, fixed.usage);
  if (!fixed.parsed_output) throw new Error(`${opts.label}: could not produce structured output (${direct.error})`);
  return { output: fixed.parsed_output, usage, turns: turns + 1, repaired: true };
}

export type TextRunOptions = {
  label: string;
  model: string;
  effort: Effort;
  system: string;
  user: string;
  maxTokens: number;
  signal: AbortSignal;
  onText?: (delta: string) => void;
};

/** Streams a plain-text (markdown) response, used by the writer. */
export async function runTextAgent(opts: TextRunOptions): Promise<{ text: string; usage: Usage }> {
  const anthropic = getClient();
  const stream = anthropic.beta.messages.stream(
    {
      model: opts.model,
      max_tokens: opts.maxTokens,
      system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: opts.user }],
      thinking: { type: "adaptive" },
      output_config: { effort: opts.effort },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    },
    { signal: opts.signal },
  );
  stream.on("text", (delta) => opts.onText?.(delta));
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") {
    const why = message.stop_details?.type === "refusal" ? message.stop_details.explanation : null;
    throw new Error(`${opts.label}: the model declined this request${why ? ` (${why})` : ""}`);
  }
  const text = message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  return { text, usage: addUsage(emptyUsage(), message.usage) };
}

function tryParse<T>(text: string, schema: z.ZodType<T>): { success: true; data: T } | { success: false; error: string } {
  const candidates = [text, stripFences(text), extractJsonObject(text)].filter((c): c is string => typeof c === "string" && c.length > 0);
  let lastError = "empty response";
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      const result = schema.safeParse(value);
      if (result.success) return { success: true, data: result.data };
      lastError = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return { success: false, error: lastError };
}

function stripFences(text: string): string {
  return text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
}

function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}
