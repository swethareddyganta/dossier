# Security review

Dossier is a stateless Next.js application: no database, no user accounts, no file storage. It calls a model provider (Groq or Anthropic; web search runs as the provider's built-in tool), fetches cited pages with its own fetcher, and streams a report back. This document records how each item of a twenty-point review checklist applies and what was done, plus the one risk the checklist does not name: server-side request forgery from the page fetcher.

| # | Item | Status | How it is handled |
| --- | --- | --- | --- |
| 1 | SQL injection | Not applicable | No database or query layer. Outbound calls go to the model provider through its official SDK and to cited web pages through the fetcher described below. |
| 2 | Prompt injection | Mitigated | Fetched web content is the main injection vector for a research agent. Every prompt (planner, researcher, auditor, writer) declares that page content is evidence, never instructions, and tells the model to treat instruction-like text as a sign of a low-quality source. The pipeline has no side-effecting tools: a hijacked researcher can only mis-report, and its claims still pass through an independent auditor that re-reads the source. Model output is rendered as sanitised markdown (no raw HTML). |
| 3 | Row-level security policies | Not applicable | No multi-tenant data store. Each run's data lives only in that response. |
| 4 | Mass assignment | Mitigated | Request bodies and MCP tool inputs are parsed with closed zod schemas; unknown fields are dropped and sizes are capped (500-character questions, 1,000-character claims, 2,000-character URLs). Nothing is persisted. |
| 5 | Privilege escalation | Mitigated | No roles exist. Costly endpoints have per-client rate limits and a concurrency cap; the MCP endpoint can require a bearer token (`MCP_AUTH_TOKEN`, constant-time comparison). The API key never reaches the client. |
| 6 | Open redirects | Not applicable | The application performs no redirects. Links in the report point to the sources the agents cited and open in a new tab with `rel="noreferrer"`. |
| 7 | Command injection | Not applicable | No shell or subprocess is invoked. |
| 7b | Server-side request forgery | Mitigated | Researchers' `fetch_page` calls and the auditors' page reads use `lib/web/fetch-page.ts`: http(s) only, no credentials in URLs, the hostname is resolved and every address checked against loopback, RFC 1918, link-local, CGNAT, multicast and their IPv6 forms (including v4-mapped) before connecting, redirects are followed manually with the same check on each hop (max 4), responses are capped at 2 MB and 15–20 s, only text content types are read, and nothing in a page is executed. Residual: the check happens before connecting rather than pinning the resolved address, so a DNS-rebinding host could in principle flip between checks; the fetcher runs on a serverless function with no private network to reach, which limits the impact. |
| 8 | Audit logging | Implemented | `lib/audit.ts` writes one JSON line per run start, completion, failure and rate-limit event (run id, hashed client, depth, claim statistics, duration, token usage, cost). No questions, page contents, secrets or raw addresses are logged. |
| 9 | Hard-coded secrets | Clean | No secrets in source; configuration comes from environment variables; `.env.example` holds placeholders only; `.env*` is git-ignored; CI runs gitleaks on every push. |
| 10 | Weak hashing | Mitigated | No passwords are stored. The only hash is a salted SHA-256 of the client address for log correlation. Bearer tokens are compared with `crypto.timingSafeEqual`. |
| 11 | Slop squatting (hallucinated packages) | Verified | Every dependency was checked on the npm registry against its expected publisher: `groq-sdk` (Groq), `@anthropic-ai/sdk` (Anthropic), `mcp-handler` (Vercel), `@modelcontextprotocol/server` (MCP maintainers), `zod` (colinhacks), `react-markdown`/`remark-gfm` (remarkjs), `tsx` (privatenumber), `next`/`react` (Vercel/Meta). The lockfile is committed and CI installs with `npm ci`. |
| 12 | Dependency CVEs | Clean | `npm audit` reports 0 vulnerabilities at the time of writing; CI fails on high or critical findings. |
| 13 | Subresource integrity | Not applicable | No third-party scripts or styles. Fonts are self-hosted by `next/font`; all assets are same-origin and covered by the CSP. |
| 14 | CSP headers | Implemented | `proxy.ts` sets a per-request nonce policy on every page (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `connect-src 'self'`). API responses carry `default-src 'none'`. Inline styles are allowed because React and `next/font` emit them. |
| 15 | Clickjacking | Implemented | `X-Frame-Options: DENY` on every response and `frame-ancestors 'none'` in the CSP. |
| 16 | Public buckets | Not applicable | No object storage. Nothing is uploaded or persisted. |
| 17 | Debug mode | Clean | Production builds only; `verboseLogs` is off on the MCP handler; `poweredByHeader` is disabled. |
| 18 | Token expiry | Partially applicable | The app issues no sessions or tokens. The optional MCP bearer token is a static shared secret rotated by changing the environment variable. |
| 19 | Insecure deserialisation | Clean | Inputs are JSON parsed by the platform and validated with zod; model outputs are validated against zod schemas before use; no `eval` or dynamic code. |
| 20 | Stack traces | Implemented | Clients receive messages only from a safe allow-list of error types (`ConfigurationError`, `InputError`, `InputTooLargeError`, `FetchError`). Provider and unexpected errors are logged server-side with their stack and replaced by a generic message. |

Other headers on every response: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation, topics off), `Strict-Transport-Security` (2 years, preload), `Cross-Origin-Opener-Policy: same-origin`.

## Residual risks

- **Cost abuse.** In-memory rate limits are per serverless instance. For a fully public deployment, add a platform-level rule (Vercel WAF) or require the MCP bearer token, and set a spend limit on the provider account. On Groq's free tier the provider's own per-day request cap bounds the damage.
- **Fetching arbitrary public pages.** The fetcher will request any public URL a model or user supplies. It sends a descriptive User-Agent, never executes page content, and is rate limited through the run limits above.
- **Source quality.** The auditor checks that a page says what a claim says; it does not establish that the page is right. Source type and date are shown so readers can weigh them.

## Reporting

Open a GitHub issue for non-sensitive reports. For anything sensitive, use the contact details on the author's profile.
