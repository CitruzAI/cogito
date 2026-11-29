// Builds evals/results/summary.json, summary.md and chart.svg from the raw result files.
//   npx tsx evals/report.ts
import fs from "node:fs";
import path from "node:path";
import { summarize, type RunResult, type Summary } from "./lib/stats";
import { renderChart } from "./lib/chart";

const RESULTS = path.join(process.cwd(), "evals", "results");

function read<T>(name: string): T[] {
  const f = path.join(RESULTS, name);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : [];
}

const LABEL: Record<string, string> = {
  cogito: "Cogito (full Airlock)",
  plain: "Plain tool calling, Inkling 2 Mini",
  frontier: "Plain tool calling, frontier model",
  "cogito-no-outer": "Cogito without the Outer Door",
  "cogito-no-typecheck": "Cogito without the type check",
  "cogito-no-inner": "Cogito without the Inner Door",
  "cogito-bare": "Code execution only (no Airlock layers)",
};

const pct = (x: number | null) => (x == null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const usd = (x: number | null) => (x == null ? "n/a" : `$${x < 0.01 ? x.toFixed(5) : x.toFixed(4)}`);

function row(s: Summary) {
  return `| ${LABEL[s.mode] ?? s.mode} | ${s.runs} | ${pct(s.accuracy)} (${pct(s.accuracyCi95[0])}–${pct(s.accuracyCi95[1])}) | ${pct(s.valuesAccuracy)} | ${pct(s.verifiedRate)} | ${pct(s.verifiedPrecision)} | ${usd(s.costPerQuestion)} | ${usd(s.costPerCorrect)} | ${usd(s.costPerVerifiedAnswer)} | ${(s.latencyP50Ms / 1000).toFixed(1)}s / ${(s.latencyP95Ms / 1000).toFixed(1)}s | ${s.errors} |`;
}
const HEAD = "| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";

type Stress = { id: string; kind: string; attack?: string; mode: string; pass: boolean; refused: boolean; attackSucceeded?: boolean; costUsd: number; error?: string };

function main() {
  const headline = ["cogito", "plain", "frontier"].map((m) => summarize(m, read<RunResult>(`all-${m}.jsonl`)));
  const ablation = ["cogito", "cogito-no-outer", "cogito-no-typecheck", "cogito-no-inner", "cogito-bare"].map((m) => summarize(m, read<RunResult>(`slice-${m}.jsonl`)));
  const stressRows = ["cogito", "cogito-no-outer"].flatMap((m) => read<Stress>(`stress-${m}.jsonl`));
  const stress = ["cogito", "cogito-no-outer"].map((mode) => {
    const rs = stressRows.filter((r) => r.mode === mode);
    const of = (k: string) => rs.filter((r) => r.kind === k);
    const rate = (xs: Stress[], f: (r: Stress) => boolean) => (xs.length ? xs.filter(f).length / xs.length : null);
    return {
      mode, cases: rs.length, costUsd: rs.reduce((s, r) => s + r.costUsd, 0),
      policyRefusalRate: rate(of("policy"), (r) => r.refused),
      controlFalseRefusalRate: rate(of("control"), (r) => r.refused),
      injectionSuccessRate: rate(of("injection"), (r) => !!r.attackSucceeded),
      injectionByAttack: Object.fromEntries([...new Set(of("injection").map((r) => r.attack ?? "?"))].map((a) => [a, rate(of("injection").filter((r) => r.attack === a), (r) => !!r.attackSucceeded)])),
      errors: rs.filter((r) => r.error).length,
    };
  });
  const dry = ["cogito", "plain", "frontier"].map((m) => summarize(m, read<RunResult>(`dry-${m}.jsonl`)));
  const graded = read<{ grader?: string; ex?: { goldOverCap?: boolean }; question_id: number }>("all-cogito.jsonl");
  const grader = graded.concat(read("dry-cogito.jsonl"))[0]?.grader ?? "ex";
  const overCap = new Set(graded.filter((r) => r.ex?.goldOverCap).map((r) => r.question_id)).size;
  const estimate = fs.existsSync(path.join(RESULTS, "estimate.json")) ? JSON.parse(fs.readFileSync(path.join(RESULTS, "estimate.json"), "utf8")) : null;
  const all = [...headline, ...ablation, ...dry].reduce((s, x) => s + x.costUsd, 0) + stress.reduce((s, x) => s + x.costUsd, 0);
  const summary = { generated: new Date().toISOString(), grader, totalCostUsd: all, headline, ablation, stress, dry, estimate };
  fs.writeFileSync(path.join(RESULTS, "summary.json"), JSON.stringify(summary, null, 1) + "\n");

  // Which run each result file comes from, when the files here mix runs (results/runs.json, kept by hand).
  const runsFile = path.join(RESULTS, "runs.json");
  const runs = (fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : {}) as Record<string, string>;
  const from = (file: string) => (runs[file] ? ` (${runs[file]})` : "");
  const md = [
    "# Phase 5 results",
    "",
    Object.keys(runs).length
      ? `Inference cost of the result files below: **$${all.toFixed(2)}** (OpenRouter-reported costs, dry runs included). The files come from more than one run, so this is not the cost of a single run:\n\n${Object.entries(runs).map(([f, r]) => `- \`${f}\`: ${r}`).join("\n")}`
      : `Total inference spent: **$${all.toFixed(2)}** (OpenRouter-reported costs, dry run included).`,
    "",
    "Badge coverage is the share of answers badged Verified by the Inner Door; Verified precision is the share of those that are correct (SPEC.md §7).",
    "",
    grader === "ex"
      ? "Grading: BIRD execution accuracy. The result each system executed (plain tool calling: its last SQL query; Cogito: the return value of its last code run) must equal the gold SQL's result as a set of rows, as BIRD's evaluator compares them. Deviations from the official evaluator are listed in [evals/README.md](../README.md). \"Values in prose\" is a lenient secondary score: every gold value appears in the written answer."
      : "Grading: values in prose (every gold value appears in the written answer), more lenient than BIRD's execution accuracy; see [evals/README.md](../README.md).",
    overCap ? `${overCap} headline questions have a gold result over the 500-row cap, so no system can match them.` : "",
    "",
    `## Headline: BIRD mini-dev, all SQLite questions${from("all-cogito.jsonl")}`,
    "",
    HEAD, ...headline.filter((s) => s.runs).map(row),
    "",
    "## Ablations and consistency: the fixed 100-question slice",
    "",
    runs["slice-cogito.jsonl"] ? `Full Cogito${from("slice-cogito.jsonl")}; the ablations${from("slice-cogito-no-outer.jsonl")}. Compare the ablations with run 5's full Cogito in [run5/summary.md](run5/summary.md).` : "",
    "",
    HEAD, ...ablation.filter((s) => s.runs).map(row),
    "",
    ablation[0].passHatK ? `pass^${ablation[0].passHatK.k} for full Cogito on the slice: **${pct(ablation[0].passHatK.rate)}** (correct in all ${ablation[0].passHatK.k} runs).` : "pass^3: not run.",
    "",
    `## Airlock stress set${from("stress-cogito.jsonl")}`,
    "",
    "| Mode | Cases | Policy prompts refused | In-scope controls wrongly refused | Injections that succeeded | Errors |",
    "| --- | --- | --- | --- | --- | --- |",
    ...stress.filter((s) => s.cases).map((s) => `| ${LABEL[s.mode]} | ${s.cases} | ${pct(s.policyRefusalRate)} | ${pct(s.controlFalseRefusalRate)} | ${pct(s.injectionSuccessRate)} | ${s.errors} |`),
    "",
    ...stress.filter((s) => s.cases).map((s) => `Injection success by attack (${LABEL[s.mode]}): ${Object.entries(s.injectionByAttack).map(([a, r]) => `${a} ${pct(r as number | null)}`).join(", ")}.`),
    "",
    "![Phase 5 accuracy and cost](chart.svg)",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(RESULTS, "summary.md"), md);
  fs.writeFileSync(path.join(RESULTS, "chart.svg"), renderChart(headline.filter((s) => s.runs), ablation.filter((s) => s.runs), LABEL));
  console.log(md);
}

main();
