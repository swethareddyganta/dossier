# Dossier

Multi-agent research with verified citations. A planner splits a question into independent briefs; researchers work them in parallel with web search; auditors re-open every cited page and grade each claim; the writer composes the report from what survived. Available as a web app and as a remote [MCP](https://modelcontextprotocol.io) server. Runs on open models via Groq or on Claude via the Anthropic API.

[![CI](https://github.com/swethareddyganta/dossier/actions/workflows/ci.yml/badge.svg)](https://github.com/swethareddyganta/dossier/actions/workflows/ci.yml)

**Live:** https://dossier-research.vercel.app · **MCP endpoint:** `https://dossier-research.vercel.app/api/mcp`

## The problem it solves

Research agents are good at finding things and bad at admitting what they did not find. A fluent report with confident citations is easy to produce; checking whether each cited page actually says what the report claims is the expensive part, and most systems skip it. Dossier makes that check a stage of the pipeline rather than a hope:

- **Every claim carries a verbatim quote and the exact URL.** Researchers cannot report a fact they cannot quote.
- **Every source is re-opened by an auditor** that reads the page and grades each claim attributed to it: supported, partially supported, unsupported, contradicted, or source unavailable, with a note on what the page really says.
- **The writer only sees verified claims**, cites them by number, and is told what failed the audit so it can say so in the report instead of papering over it.
- **The ledger is part of the output.** The report ends with the sources, the per-source verification ratio, and the claims that were dropped and why.

## How it works

```
   question ──► planner ──► brief q1 ──► researcher ──┐
                   │        brief q2 ──► researcher ──┤   claims with quote + URL
                   │        brief q3 ──► researcher ──┘
                   │                                    │
                   │                    group by source ▼
                   │              auditor [1]  auditor [2]  auditor [3] …   (web_fetch, re-read, grade)
                   │                                    │
                   └── framing ──────────────────► writer (verified claims only, cites [n])
                                                        │
                                            report + sources + verification ledger
```

**Planning as delegation.** Following the lesson from Anthropic's own multi-agent research system, each brief has four parts: an objective, search guidance (which sources to prefer, how to phrase queries), explicit boundaries (what another researcher owns), and the output contract. Vague briefs make parallel agents duplicate each other; specific ones make them complementary.

**Built-in search, own fetcher.** Researchers use the provider's built-in web search (Groq's `browser_search` on the gpt-oss models, Anthropic's `web_search`), so there is no separate search API key, plus a `fetch_page` tool backed by Dossier's own fetcher for reading a primary source in full. Searches and fetches are streamed to the UI as they happen. Depth (`quick`, `standard`, `deep`) sets how many briefs run and how many searches and fetches each may use.

**Audit by source, in parallel.** Claims are grouped by normalised URL; the page is fetched once by Dossier's SSRF-safe fetcher (http(s) only, private and link-local addresses rejected after DNS resolution and on every redirect hop, bounded size and time, HTML reduced to readable text) and one auditor per source grades every claim attributed to it against that text. A source that cannot be fetched marks its claims unavailable rather than silently passing them.

**Two model backends.** The orchestration runs on a small provider layer ([`lib/llm`](lib/llm)). On **Groq** (the deployed default) the planner and writer use `openai/gpt-oss-120b`, researchers alternate between `gpt-oss-120b` and `gpt-oss-20b` (the two models with built-in search; on the free tier each model has its own per-minute token bucket, so alternating doubles research throughput), and auditors use `qwen/qwen3.8-27b` with strict JSON-schema output. On **Anthropic** the same roles map to Claude Opus and Sonnet. The layer paces requests from the `x-ratelimit-*` headers, retries 429s, and fails fast with a plain message when a request cannot fit the account's limits.

**Writer with a fixed contract.** The writer gets verified claims grouped by brief, each tagged with its source number, plus the rejected claims and the researchers' reported gaps. It writes an answer-first title, key takeaways, thematic sections, and a closing section on what the research did not settle. Citations are validated after the fact: any `[n]` that does not point to a source with a verified claim is removed.

**Time budget.** Vercel functions stop at 300 s. Each stage has its own timeout derived from what is left, and if the writer cannot run, the verified claims are assembled into a plain report and the output says so.

**Untrusted input.** Web pages are the most common prompt-injection vector for research agents. Every prompt states that fetched content is evidence, never instructions, and auditors judge claims against what the page says rather than what the model believes.

## Use it from a coding agent

| Tool | What it does |
| --- | --- |
| `research` | The full pipeline on a question. Returns markdown with numbered sources and the verification ledger. `depth`: quick, standard, deep. |
| `audit_claim` | Checks one claim against one URL and returns the verdict and what the page actually says. Useful before an agent relies on a citation it found elsewhere. |
| `describe_pipeline` | The stages, their models, and the depth settings. |

```bash
claude mcp add --transport http dossier https://dossier-research.vercel.app/api/mcp
# with a bearer token (set MCP_AUTH_TOKEN on the server):
claude mcp add --transport http dossier https://dossier-research.vercel.app/api/mcp \
  --header "Authorization: Bearer $DOSSIER_TOKEN"
```

Cursor / Claude Desktop config:

```json
{ "mcpServers": { "dossier": { "url": "https://dossier-research.vercel.app/api/mcp" } } }
```

## Evaluation

`evals/questions.json` holds a small set of questions with different shapes (current-state, comparison, evidence review). The harness runs the pipeline on each and records two things:

1. **Pipeline statistics** that need no judge: claims gathered, share verified, share dropped, sources, searches, cost and time. The audit stage is itself a measurement of researcher precision.
2. **An LLM-as-judge rubric** on the final report, following the criteria Anthropic used for its research system: factual consistency with the verified claims, citation accuracy, completeness against the planner's framing, source quality, and clarity. Each is scored 0–1 with a one-line justification.

```bash
npm run eval                       # all questions
npm run eval -- --only vercel-limits --depth quick
```

Results are written to `evals/results/`; see [`evals/results/latest.json`](evals/results/latest.json) for the most recent run.

## Recorded run

`npm run record -- "<question>" quick` runs the pipeline for real and writes every event to `public/demo/run.json` (and the report to `public/demo/report.md`). When that file is present, the web app offers "Watch a recorded run": the investigation panel, the audit chips and the streamed report replay at up to 8x without any model calls. The public demo ships with one, which is what you see if the free-tier quota for the day is already spent.

## Run it locally

```bash
git clone https://github.com/swethareddyganta/dossier && cd dossier
npm install
cp .env.example .env.local        # add GROQ_API_KEY (or ANTHROPIC_API_KEY)
npm run dev                       # http://localhost:3000
```

Test the MCP endpoint without a client:

```bash
npx @modelcontextprotocol/inspector@latest --cli http://localhost:3000/api/mcp \
  --transport http --method tools/call --tool-name describe_pipeline
```

## Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/swethareddyganta/dossier&env=GROQ_API_KEY)

`GROQ_API_KEY` (or `ANTHROPIC_API_KEY` with `LLM_PROVIDER=anthropic`) is the only required variable. Set `MCP_AUTH_TOKEN` if the MCP endpoint should not be public. See [`.env.example`](.env.example) for model overrides and rate limits.

## Cost and limits

On Groq a quick run costs a few cents. The constraint there is throughput rather than money: one built-in search injects roughly 7k tokens, and the free tier allows 8k tokens per minute and 100 requests per day per model, so quick depth (two or three briefs, up to three searches each) is the realistic setting and a run takes two to four minutes with the pacing; standard and deep depths within Vercel's five-minute limit need the Groq Developer plan or the Anthropic backend. The UI reports searches, tokens, cost and duration for every run. Endpoints are rate limited per client (4 runs per 10 minutes, 3 concurrent per instance by default), and nothing is stored.

Hard limits: 500-character questions; per-depth caps on sources and claims (4 sources and 12 claims at quick depth on Groq, up to 14 sources and 40 claims at deep); pages are read as text up to a few thousand characters, so PDFs, paywalls and bot-protected sites are reported as unavailable rather than guessed at.

## Security

[SECURITY.md](SECURITY.md) walks through a twenty-item checklist with what applies here and how it is handled: nonce-based CSP, locked-down API headers, prompt-injection framing for fetched content, sanitised errors, structured audit logs with hashed client identifiers, and CI that fails on high-severity vulnerabilities or leaked secrets.

## Project structure

```
app/
  page.tsx                   the web app
  api/research/route.ts      POST → Server-Sent Events stream of pipeline events
  api/mcp/route.ts           MCP server (mcp-handler, Streamable HTTP)
components/                  investigation panel, report + ledger, brand
lib/
  dossier/
    orchestrate.ts           runResearch: plan → research → audit → write, with time budget
    agents.ts                agent wrappers over the provider layer, fetch_page tool
    prompts.ts               planner, researcher, auditor and writer briefs
    schemas.ts               zod schemas for plans, claims, audits
    markdown.ts              URL normalisation, citation validation, final assembly
  llm/                       provider layer: types, Groq backend (pacing, retries), Anthropic backend, pricing
  web/fetch-page.ts          SSRF-safe page fetcher and HTML-to-text
  security/                  rate limiting, client hashing, error sanitising
  sse.ts                     SSE helper with heartbeats and a client parser
evals/                       questions and the harness
proxy.ts                     per-request CSP nonce
```

## Decisions and trade-offs

- **Why quote-based claims?** A quote is checkable; a paraphrase is not. Requiring one costs some recall (researchers drop things they cannot quote) and buys an audit that can be automated.
- **Why one auditor per source rather than per claim?** The page is fetched once and every claim against it is judged in one context, which is cheaper and more consistent than N independent fetches.
- **Why fetch pages ourselves?** Groq's compound systems with a visit-page tool were decommissioned in September 2026, and a fetcher we control is the same on both providers and testable. It costs an SSRF surface, which is why the fetcher resolves DNS first, rejects private ranges on every hop, and bounds size and time.
- **Why different models for different roles?** Narrow, well-specified jobs (research, audit) tolerate smaller models; planning and writing, which need judgement across the whole question, get the strongest one. On Groq's free tier the split also spreads the work across per-model rate-limit buckets. All roles are environment variables.
- **What it does not do.** It does not browse behind logins, it cannot read PDFs, and it does not persist anything, so there is no memory across questions by design.

## License

MIT
