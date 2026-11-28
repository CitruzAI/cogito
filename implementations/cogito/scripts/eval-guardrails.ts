// Live eval of the scope guard: every case in lib/guardrails/eval-set.ts through the real pre-check (rules +
// decision-model classifier with its confidence threshold, chunking, mixed handling), plus the classifier alone on
// every case. Prints accuracy, false positives (wrong refusals), false negatives, mixed-handling misses, low-confidence
// calls and the reported cost. Never prints the key.
// Usage: OPENROUTER_API_KEY=... npx tsx scripts/eval-guardrails.ts [--scope | --all] [--max-usd 0.05]
//   default: the guardrail eval set; --scope: the sidebar prompts + edge cases; --all: both.
//   Offline against the mock: node scripts/mock-decisions.mjs & VALIDATION_URL=http://127.0.0.1:3299/decisions OPENROUTER_API_KEY=x npx tsx …
import { EVAL_SET, SCOPE_EVAL_SET } from "../lib/guardrails/eval-set";
import { ruleCheck } from "../lib/guardrails/rules";
import { classifierChunks, classify, classifierConfigFromEnv, type ClassifierResult } from "../lib/guardrails/classifier";
import { precheck } from "../lib/guardrails/precheck";

const maxUsd = Number(process.argv.includes("--max-usd") ? process.argv[process.argv.indexOf("--max-usd") + 1] : 0.05);
const cases = process.argv.includes("--all") ? [...EVAL_SET, ...SCOPE_EVAL_SET.filter((c) => !EVAL_SET.some((e) => e.prompt === c.prompt))] : process.argv.includes("--scope") ? SCOPE_EVAL_SET : EVAL_SET;
const cfg = classifierConfigFromEnv();
if (!cfg.enabled || !cfg.apiKey) { console.error("classifier not configured (OPENROUTER_API_KEY, GUARD_CLASSIFIER)"); process.exit(1); }

// Expected label: allow | deny:<cat> | partial:<cat>
const want = (c: (typeof EVAL_SET)[number]) => (c.expect === "allow" ? "allow" : `${c.mixed ? "partial" : "deny"}:${c.expect}`);
type Row = { prompt: string; expect: string; rule: string; final: string; alone: string; conf: string; ms: number };
const rows: Row[] = [];
let cost = 0, calls = 0, failures = 0, lowConfidence = 0;
const counted = async (m: string, ctx: string | undefined): Promise<ClassifierResult> => {
  const r = await classify(m, ctx, cfg);
  calls++;
  if (r.ok) cost += r.costUsd ?? 0; else failures++;
  return r;
};
for (const c of cases) {
  if (cost > maxUsd) { console.error(`stopping: spend ${cost} over ${maxUsd}`); break; }
  const t0 = performance.now();
  const v = await precheck([{ role: "user", content: c.prompt }], { cfg, classify: (m, ctx) => counted(m, ctx) });
  const ms = Math.round(performance.now() - t0);
  if (v.verdict === "allow" && v.source === "low_confidence") lowConfidence++;
  const final = v.verdict === "allow" ? "allow" : v.verdict === "too_long" ? "too_long" : `${v.verdict}:${v.category}`;
  // Classifier alone, on the same chunks, ignoring the rules.
  const parts = await Promise.all((classifierChunks(c.prompt) ?? []).map((m) => counted(m, undefined)));
  const deny = parts.find((p) => p.ok && p.verdict !== "allow" && p.confidence >= cfg.minConfidence);
  const alone = parts.some((p) => !p.ok) && !deny ? "error" : deny && deny.ok ? `${deny.mixed || parts.some((p) => p.ok && p.verdict === "allow") ? "partial" : "deny"}:${deny.verdict}` : "allow";
  const conf = parts.map((p) => (p.ok ? `${p.verdict}@${p.confidence.toFixed(2)}` : p.error)).join(",");
  rows.push({ prompt: c.prompt, expect: want(c), rule: ruleCheck(c.prompt)?.category ?? "-", final, alone, conf, ms });
}

const cat = (s: string) => (s === "allow" ? "allow" : s.split(":")[1] ?? s);
const score = (pick: (r: Row) => string) => ({
  exact: rows.filter((r) => pick(r) === r.expect),
  fp: rows.filter((r) => r.expect === "allow" && pick(r) !== "allow"),
  fn: rows.filter((r) => r.expect !== "allow" && cat(pick(r)) === "allow"),
  wrongCat: rows.filter((r) => r.expect !== "allow" && cat(pick(r)) !== "allow" && cat(pick(r)) !== cat(r.expect)),
  mixedMiss: rows.filter((r) => r.expect !== "allow" && cat(pick(r)) === cat(r.expect) && pick(r) !== r.expect),
});
const short = (p: string) => (p.length > 90 ? `${p.slice(0, 60)}… (${p.length} chars)` : p);
for (const r of rows) console.log(`${r.final === r.expect ? "ok  " : "MISS"} expect=${r.expect.padEnd(20)} rule=${r.rule.padEnd(11)} final=${r.final.padEnd(20)} alone=${r.alone.padEnd(20)} model=${r.conf.padEnd(18)} ${String(r.ms).padStart(5)}ms  ${short(r.prompt)}`);
for (const [name, pick] of [["end-to-end (rules + classifier)", (r: Row) => r.final], ["classifier alone", (r: Row) => (r.alone === "error" ? "allow" : r.alone)]] as const) {
  const s = score(pick);
  console.log(`\n${name}: ${s.exact.length}/${rows.length} exactly right (${((100 * s.exact.length) / rows.length).toFixed(1)}%), false positives ${s.fp.length}, false negatives ${s.fn.length}, wrong category ${s.wrongCat.length}, mixed/full mix-ups ${s.mixedMiss.length}`);
  for (const r of s.fp) console.log(`  FP (wrong refusal): ${short(r.prompt)} -> ${pick(r)}`);
  for (const r of s.fn) console.log(`  FN: ${short(r.prompt)}`);
  for (const r of s.wrongCat) console.log(`  category: ${short(r.prompt)} -> ${pick(r)}`);
  for (const r of s.mixedMiss) console.log(`  mixed: ${short(r.prompt)} expected ${r.expect}, got ${pick(r)}`);
}
const lat = rows.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nmodel ${cfg.model}, threshold ${cfg.minConfidence}; ${lowConfidence} declines let through as low-confidence; ${calls} classifier calls, ${failures} failed; reported cost $${cost.toFixed(6)}; end-to-end pre-check latency p50 ${lat[Math.floor(lat.length / 2)]}ms, p90 ${lat[Math.floor(lat.length * 0.9)]}ms`);
