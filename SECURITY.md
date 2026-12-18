# Security review

Dossier is a stateless Next.js application: no database, no user accounts, no file storage. It calls the Anthropic API (whose server-side tools perform the web searches and fetches) and streams a report back. This document records how each item of a twenty-point review checklist applies and what was done.

| # | Item | Status | How it is handled |
| --- | --- | --- | --- |
| 1 | SQL injection | Not applicable | No database or query layer. The only outbound calls go to the Anthropic API through the official SDK. |
| 2 | Prompt injection | Mitigated | Fetched web content is the main injection vector for a research agent. Every prompt (planner, researcher, auditor, writer) declares that page content is evidence, never instructions, and tells the model to treat instruction-like text as a sign of a low-quality source. The pipeline has no side-effecting tools: a hijacked researcher can only mis-report, and its claims still pass through an independent auditor that re-reads the source. Model output is rendered as sanitised markdown (no raw HTML). |
| 3 | Row-level security policies | Not applicable | No multi-tenant data store. Each run's data lives only in that response. |
| 4 | Mass assignment | Mitigated | Request bodies and MCP tool inputs are parsed with closed zod schemas; unknown fields are dropped and sizes are capped (500-character questions, 1,000-character claims, 2,000-character URLs). Nothing is persisted. |
| 5 | Privilege escalation | Mitigated | No roles exist. Costly endpoints have per-client rate limits and a concurrency cap; the MCP endpoint can require a bearer token (`MCP_AUTH_TOKEN`, constant-time comparison). The API key never reaches the client. |
| 6 | Open redirects | Not applicable | The application performs no redirects. Links in the report point to the sources the agents cited and open in a new tab with `rel="noreferrer"`. |
| 7 | Command injection | Not applicable | No shell or subprocess is invoked. Web fetching happens inside Anthropic's server-side tool, not on this server, so no URL supplied by a model or a user is ever fetched by this process (no SSRF surface). |
| 8 | Audit logging | Implemented | `lib/audit.ts` writes one JSON line per run start, completion, failure and rate-limit event (run id, hashed client, depth, claim statistics, duration, token usage, cost). No questions, page contents, secrets or raw addresses are logged. |
| 9 | Hard-coded secrets | Clean | No secrets in source; configuration comes from environment variables; `.env.example` holds placeholders only; `.env*` is git-ignored; CI runs gitleaks on every push. |
| 10 | Weak hashing | Mitigated | No passwords are stored. The only hash is a salted SHA-256 of the client address for log correlation. Bearer tokens are compared with `crypto.timingSafeEqual`. |
| 11 | Slop squatting (hallucinated packages) | Verified | Every dependency was checked on the npm registry against its expected publisher: `@anthropic-ai/sdk` (Anthropic), `mcp-handler` (Vercel), `@modelcontextprotocol/server` (MCP maintainers), `zod` (colinhacks), `react-markdown`/`remark-gfm` (remarkjs), `tsx` (privatenumber), `next`/`react` (Vercel/Meta). The lockfile is committed and CI installs with `npm ci`. |
| 12 | Dependency CVEs | Clean | `npm audit` reports 0 vulnerabilities at the time of writing; CI fails on high or critical findings. |
| 13 | Subresource integrity | Not applicable | No third-party scripts or styles. Fonts are self-hosted by `next/font`; all assets are same-origin and covered by the CSP. |
| 14 | CSP headers | Implemented | `proxy.ts` sets a per-request nonce policy on every page (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `connect-src 'self'`). API responses carry `default-src 'none'`. Inline styles are allowed because React and `next/font` emit them. |
| 15 | Clickjacking | Implemented | `X-Frame-Options: DENY` on every response and `frame-ancestors 'none'` in the CSP. |
| 16 | Public buckets | Not applicable | No object storage. Nothing is uploaded or persisted. |
| 17 | Debug mode | Clean | Production builds only; `verboseLogs` is off on the MCP handler; `poweredByHeader` is disabled. |
| 18 | Token expiry | Partially applicable | The app issues no sessions or tokens. The optional MCP bearer token is a static shared secret rotated by changing the environment variable. |
| 19 | Insecure deserialisation | Clean | Inputs are JSON parsed by the platform and validated with zod; model outputs are validated against zod schemas before use; no `eval` or dynamic code. |
| 20 | Stack traces | Implemented | Clients receive messages only from a safe allow-list of error types (`ConfigurationError`, `InputError`). Provider and unexpected errors are logged server-side with their stack and replaced by a generic message. |

Other headers on every response: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation, topics off), `Strict-Transport-Security` (2 years, preload), `Cross-Origin-Opener-Policy: same-origin`.

## Residual risks

- **Cost abuse.** In-memory rate limits are per serverless instance. For a fully public deployment, add a platform-level rule (Vercel WAF) or require the MCP bearer token, and set a spend limit on the Anthropic key.
- **Source quality.** The auditor checks that a page says what a claim says; it does not establish that the page is right. Source type and date are shown so readers can weigh them.

## Reporting

Open a GitHub issue for non-sensitive reports. For anything sensitive, use the contact details on the author's profile.
