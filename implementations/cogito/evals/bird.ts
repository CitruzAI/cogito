// BIRD mini-dev runner. One mode per process (the Airlock config is process-wide), questions in parallel.
//
//   npx tsx evals/bird.ts --mode cogito --set all|slice|dry [--repeat 3] [--concurrency 4] [--out evals/results/x.jsonl]
//   npx tsx evals/bird.ts --make-slice      writes evals/data/slice.json and evals/data/dry.json from questions.json
//
// Results are appended as JSON lines and the run resumes: a (question, repeat) already in the output is skipped.
import { isCreditError, OUT_OF_CREDIT_EXIT } from "./lib/credit";
import fs from "node:fs";
import path from "node:path";
import { answer, graderFromEnv, MODES, isCogito, type Mode } from "./lib/runners";
import { gradeEx } from "./lib/ex";
import { gradeAnswer } from "./lib/grade";
import { stratifiedSlice, type BirdQuestion } from "./lib/slice";
import { dbPathFor, goldRows, loadQuestions } from "./lib/bird-data";

const DATA = path.join(process.cwd(), "evals", "data");
export const SLICE_FILE = path.join(DATA, "slice.json");
export const DRY_FILE = path.join(DATA, "dry.json");
const SLICE_SEED = 20261128;
const DRY_SEED = 7;

function arg(name: string, dflt?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

export function idsFor(set: string, questions: BirdQuestion[]): number[] {
  if (set === "all") return questions.map((q) => q.question_id);
  const file = set === "slice" ? SLICE_FILE : set === "dry" ? DRY_FILE : set;
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { ids: number[] }).ids;
}

let outOfCredit = "";

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length && !outOfCredit) await fn(items[i++]);
  }));
}

async function main() {
  const questions = loadQuestions();
  if (process.argv.includes("--make-slice")) {
    fs.mkdirSync(DATA, { recursive: true });
    const slice = stratifiedSlice(questions, 100, SLICE_SEED);
    // The dry run is drawn from the slice, so its cost reflects the questions the ablations use.
    const dry = stratifiedSlice(questions.filter((q) => slice.includes(q.question_id)), 20, DRY_SEED);
    fs.writeFileSync(SLICE_FILE, JSON.stringify({ seed: SLICE_SEED, stratified_by: ["db_id", "difficulty"], ids: slice }, null, 1) + "\n");
    fs.writeFileSync(DRY_FILE, JSON.stringify({ seed: DRY_SEED, from: "slice", ids: dry }, null, 1) + "\n");
    console.log(`slice: ${slice.length} ids, dry: ${dry.length} ids`);
    return;
  }
  const mode = arg("mode") as Mode;
  if (!MODES.includes(mode)) throw new Error(`--mode must be one of ${MODES.join(", ")}`);
  const set = arg("set", "dry")!;
  const repeat = Number(arg("repeat", "1"));
  const concurrency = Number(arg("concurrency", "4"));
  const out = arg("out", path.join("evals", "results", `${set}-${mode}.jsonl`))!;
  const ids = new Set(idsFor(set, questions));
  const grader = graderFromEnv();
  const byId = questions.filter((q) => ids.has(q.question_id));

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const done = new Set<string>();
  if (fs.existsSync(out)) {
    for (const line of fs.readFileSync(out, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as { question_id: number; repeat: number; error?: string };
      if (!r.error) done.add(`${r.question_id}:${r.repeat}`);
    }
  }
  const jobs = byId.flatMap((q) => Array.from({ length: repeat }, (_, k) => ({ q, repeat: k + 1 }))).filter((j) => !done.has(`${j.q.question_id}:${j.repeat}`));
  console.log(`[bird] ${mode} on ${set} (grader: ${grader}): ${byId.length} questions × ${repeat}, ${jobs.length} to run`);

  let n = 0;
  let spent = 0;
  await pool(jobs, concurrency, async ({ q, repeat: k }) => {
    const gold = goldRows(q);
    const a = await answer(mode, { question: q.question, evidence: q.evidence }, dbPathFor(q.db_id));
    if (isCreditError(a.error)) { outOfCredit ||= a.error!; return; }
    const g = gradeAnswer(a.text, gold);
    // EX grades the result data the system executed (evals/lib/ex.ts); the value grade is kept as a second column.
    const ex = gradeEx(a.result, gold);
    spent += a.costUsd;
    const row = {
      question_id: q.question_id, db_id: q.db_id, difficulty: q.difficulty, repeat: k, mode, grader,
      correct: !a.error && (grader === "ex" ? ex.correct : g.correct), correctEx: !a.error && ex.correct, correctValues: !a.error && g.correct, ex, grade: g, ...(isCogito(mode) ? { badge: a.badge ?? null, outerDoor: a.outerDoor } : {}),
      costUsd: a.costUsd, costComplete: a.costComplete, latencyMs: a.latencyMs, steps: a.steps,
      ...(a.error ? { error: a.error } : {}), answer: a.text.slice(0, 4000),
    };
    fs.appendFileSync(out, JSON.stringify(row) + "\n");
    n++;
    if (n % 10 === 0 || n === jobs.length) console.log(`[bird] ${mode} ${n}/${jobs.length} · $${spent.toFixed(4)}`);
  });
  if (outOfCredit) {
    console.error(`[bird] stopped: OpenRouter is out of credit after ${n} answers. ${outOfCredit.slice(0, 200)}`);
    process.exit(OUT_OF_CREDIT_EXIT);
  }
}

if (process.argv[1] && path.basename(process.argv[1]).startsWith("bird")) {
  main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
