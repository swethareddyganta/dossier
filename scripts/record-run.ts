/**
 * Records a real research run as a replayable event log.
 *
 *   npm run record -- "What are the current Vercel function duration limits?" quick
 *
 * Output: public/demo/run.json, which the web app can replay without an API key.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runResearch } from "../lib/dossier/orchestrate";
import type { Depth } from "../lib/dossier/schemas";

const here = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(here, "..", ".env.local"));

const [question, depthArg] = process.argv.slice(2);
if (!question) {
  console.error('usage: npm run record -- "<question>" [quick|standard|deep]');
  process.exit(1);
}
const depth = (depthArg ?? "quick") as Depth;

const started = Date.now();
const events: { t: number; event: unknown }[] = [];

runResearch(question, {
  depth,
  budgetMs: 290_000,
  onEvent: (event) => {
    events.push({ t: Date.now() - started, event });
    if (event.type === "plan_ready") console.log(`plan: ${event.plan.subquestions.length} briefs`);
    if (event.type === "researcher_done") console.log(`${event.id}: ${event.claims} claims`);
    if (event.type === "researcher_failed") console.log(`${event.id}: failed (${event.error})`);
    if (event.type === "audit_done") console.log(`audit: ${JSON.stringify(event.stats)}`);
    if (event.type === "writer_done") console.log(`writer: ${event.degraded ? "degraded" : "ok"}`);
  },
})
  .then((result) => {
    const out = path.join(here, "..", "public", "demo", "run.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ recordedAt: new Date().toISOString(), question: result.question, depth, events }));
    fs.writeFileSync(path.join(here, "..", "public", "demo", "report.md"), result.markdown);
    console.log(`recorded ${events.length} events over ${Math.round(result.durationMs / 1000)}s → public/demo/run.json (cost ~$${result.costUsd.toFixed(3)})`);
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });

function loadDotEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
