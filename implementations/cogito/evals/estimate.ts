// Projects the cost of the run.json tasks (all of Phase 5 by default) from the dry run and stops the run when it is over budget.
//   npx tsx evals/estimate.ts [--budget 25]      also: --modes prints the dry-run modes the tasks need
//   exit code 0 = under budget, 2 = over budget, 1 = error
import fs from "node:fs";
import path from "node:path";
import { dryModesFor, phase5Plan, planFor, projectCost } from "./lib/budget";

const RESULTS = path.join(process.cwd(), "evals", "results");

function readCosts(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { costUsd: number }).costUsd);
}

const i = process.argv.indexOf("--budget");
const budget = Number(i >= 0 ? process.argv[i + 1] : process.env.BUDGET_USD ?? "25");
const birdQuestions = JSON.parse(fs.readFileSync(path.join(process.env.BIRD_DIR || path.join("evals", ".data", "bird"), "questions.json"), "utf8")).length;
const stressCases = JSON.parse(fs.readFileSync(path.join("evals", "data", "stress-set.json"), "utf8")).cases.length;
const tasks = (JSON.parse(fs.readFileSync(path.join("evals", "run.json"), "utf8")) as { tasks?: string[] }).tasks;
const plan = planFor(phase5Plan({ birdQuestions, sliceQuestions: 100, stressCases }), tasks);
if (process.argv.includes("--modes")) { console.log(dryModesFor(plan).join(" ")); process.exit(0); }
const dry: Record<string, number[]> = {};
for (const mode of dryModesFor(plan)) dry[mode] = readCosts(path.join(RESULTS, `dry-${mode}.jsonl`));
const projection = projectCost(dry, plan);
const spentDry = Object.values(dry).flat().reduce((s, c) => s + c, 0);
const report = { budgetUsd: budget, dryRunSpentUsd: spentDry, dryRunQuestions: Object.fromEntries(Object.entries(dry).map(([k, v]) => [k, v.length])), ...projection, underBudget: projection.totalUsd <= budget && !projection.missing.length };
fs.mkdirSync(RESULTS, { recursive: true });
fs.writeFileSync(path.join(RESULTS, "estimate.json"), JSON.stringify(report, null, 1) + "\n");
console.log(`[estimate] dry run spent $${spentDry.toFixed(4)}; projected full run $${projection.totalUsd.toFixed(2)} (budget $${budget})`);
for (const [m, v] of Object.entries(projection.perMode)) console.log(`  ${m}: ${v.runs} runs × $${v.meanUsd.toFixed(5)} ≈ $${v.usd.toFixed(2)}`);
if (projection.missing.length) { console.error(`[estimate] no dry-run cost for: ${projection.missing.join(", ")}`); process.exit(1); }
process.exit(report.underBudget ? 0 : 2);
