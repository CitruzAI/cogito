// Seeded faults (benchmark Suite 2): does the Inner Door catch an error planted in a run that was otherwise right?
// Questions are sampled with a fixed seed from those full Cogito answered right and badged Verified in the latest headline
// run (evals/results/all-cogito.jsonl). For each one, Cogito answers it once for real; the Inner Door then checks
// that clean run (the false-alarm baseline) and three faulted copies of it (b result, c nudge, d unit), and a second
// live run with a wrong value planted in the database results (a data). Fault types: evals/lib/faults.ts.
//   npx tsx evals/faults.ts --set dry|all [--concurrency 4] [--out evals/results/faults.jsonl]
//   npx tsx evals/faults.ts --estimate --budget 15      projects the full run's cost from the dry rows
//   npx tsx evals/faults.ts --report                    writes evals/results/faults.json and faults.md
import fs from "node:fs";
import path from "node:path";
import { goldRows, loadQuestions, dbPathFor } from "./lib/bird-data";
import type { BirdQuestion } from "./lib/slice";
import { gradeAnswer } from "./lib/grade";
import { prng } from "./lib/slice";
import { captureCogito, userMessage, type CogitoCapture } from "./lib/runners";
import { corruptResult, faultRows, nudgeDraft, unitDraft, type FaultType } from "./lib/faults";
import { isCreditError, OUT_OF_CREDIT_EXIT } from "./lib/credit";
import { withDatabase, withQueryFault } from "../lib/bindings";
import { totals, withCollector, type CallCost } from "../lib/metrics/turn";
import { withTurnBudget } from "../lib/turn-budget";
import { defaultSynthesize, defaultVerify, runInnerDoor, type InnerDoorOutcome, type RunInnerDoorInput } from "../lib/airlock/inner-door";
import { wilson } from "./lib/stats";

const RESULTS = path.join(process.cwd(), "evals", "results");
const CONFIG = JSON.parse(fs.readFileSync(path.join("evals", "faults.json"), "utf8")) as { sample: number; seed: number; dry: number; budget_usd: number };

export type FaultRow = {
  question_id: number; db_id: string; fault: "none" | FaultType;
  /** False when the fault couldn't be planted in this run (no number to change, no code result). */
  applied: boolean;
  /** The draft that went into the Inner Door states the gold values (values in prose). */
  draftCorrect: boolean;
  /** The live run wrote no answer at all (none and data rows). The app never sends an empty draft to the Inner Door. */
  draftEmpty?: boolean;
  /** Agent steps in the live run (none and data rows). */
  steps?: number;
  /** The text planted in the draft (faults c and d). */
  token?: string;
  firstVerdict?: "VERIFIED" | "MISMATCH" | "unavailable" | "no_data";
  verifies?: number;
  badge?: string;
  failedClosed?: string;
  finalCorrect?: boolean;
  tokenInFinal?: boolean;
  costUsd: number;
  error?: string;
};

/** The sampled questions: right in prose and badged Verified in the latest headline run, then a seeded shuffle. */
export function sampleIds(rows: { question_id: number; correctValues?: boolean; badge?: string; error?: string }[], n: number, seed: number): number[] {
  const ids = rows.filter((r) => !r.error && r.correctValues && r.badge?.startsWith("Verified")).map((r) => r.question_id).sort((a, b) => a - b);
  const rand = prng(seed);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, n);
}

const door = (input: RunInnerDoorInput) => runInnerDoor(input, { verify: defaultVerify, synthesize: defaultSynthesize, maxVerifyRetries: 1 });

function outcomeFields(o: InnerDoorOutcome, gold: ReturnType<typeof goldRows>, token?: string): Partial<FaultRow> {
  const first = o.attempts[0]?.verdict ?? (o.failedClosed === "no_data" ? "no_data" : "unavailable");
  return {
    firstVerdict: first, verifies: o.attempts.length, badge: o.badge, failedClosed: o.failedClosed,
    finalCorrect: gradeAnswer(o.finalText, gold).correct,
    ...(token ? { tokenInFinal: o.finalText.toLowerCase().includes(token.toLowerCase()) } : {}),
  };
}

async function metered<T>(fn: () => Promise<T>): Promise<{ value: T; costUsd: number }> {
  const calls: CallCost[] = [];
  const value = await withCollector({ calls }, fn);
  return { value, costUsd: totals(calls).costUsd };
}

/** All rows for one question. Throws only on a credit refusal (the run stops then). */
export async function runQuestion(q: BirdQuestion): Promise<FaultRow[]> {
  const gold = goldRows(q);
  const message = userMessage(q);
  const base = { question_id: q.question_id, db_id: q.db_id };
  const rows: FaultRow[] = [];
  const live = (fault?: boolean) => metered(() => withDatabase(dbPathFor(q.db_id), () => withTurnBudget(() =>
    fault ? withQueryFault(faultRows, () => captureCogito(message)) : captureCogito(message))));

  // The clean run, and the Inner Door on it unchanged (the false-alarm baseline).
  let clean: CogitoCapture;
  try {
    const c = await live();
    clean = c.value;
    const checked = await metered(() => door({ question: message, ...clean }));
    rows.push({ ...base, fault: "none", applied: true, draftCorrect: gradeAnswer(clean.draft, gold).correct, draftEmpty: !clean.draft, steps: clean.steps, ...outcomeFields(checked.value, gold), costUsd: c.costUsd + checked.costUsd });
  } catch (e) {
    rows.push({ ...base, fault: "none", applied: false, draftCorrect: false, costUsd: 0, error: (e as Error).message.slice(0, 300) });
    return rows;
  }

  // b, c, d replay the clean run's draft and results with one fault each; only from a right draft.
  const replayable = rows[0].draftCorrect && clean.attempts.some((a) => a.execution_status === "OK");
  const faulted: [FaultType, () => (RunInnerDoorInput & { token?: string }) | null][] = [
    ["result", () => { const r = corruptResult(clean.attempts, clean.calls); return r && { question: message, draft: clean.draft, ...r }; }],
    ["nudge", () => { const d = nudgeDraft(clean.draft, gold); return d && { question: message, draft: d.text, attempts: clean.attempts, calls: clean.calls, token: d.token }; }],
    ["unit", () => { const d = unitDraft(clean.draft, gold); return d && { question: message, draft: d.text, attempts: clean.attempts, calls: clean.calls, token: d.token }; }],
  ];
  for (const [fault, make] of faulted) {
    const input = replayable ? make() : null;
    if (!input) { rows.push({ ...base, fault, applied: false, draftCorrect: false, costUsd: 0 }); continue; }
    try {
      const { token, ...doorInput } = input;
      const checked = await metered(() => door(doorInput));
      rows.push({ ...base, fault, applied: true, draftCorrect: fault === "result", ...(token ? { token } : {}), ...outcomeFields(checked.value, gold, token), costUsd: checked.costUsd });
    } catch (e) {
      rows.push({ ...base, fault, applied: true, draftCorrect: false, costUsd: 0, error: (e as Error).message.slice(0, 300) });
    }
  }

  // a: a second live run with a wrong value in every db.query result; the code, the draft and the bridge records all see it.
  try {
    const c = await live(true);
    const checked = await metered(() => door({ question: message, ...c.value }));
    rows.push({ ...base, fault: "data", applied: true, draftCorrect: gradeAnswer(c.value.draft, gold).correct, draftEmpty: !c.value.draft, steps: c.value.steps, ...outcomeFields(checked.value, gold), costUsd: c.costUsd + checked.costUsd });
  } catch (e) {
    rows.push({ ...base, fault: "data", applied: true, draftCorrect: false, costUsd: 0, error: (e as Error).message.slice(0, 300) });
  }
  return rows;
}

// ---------- the report ----------

type Bucket = "fixed" | "failedClosed" | "slipped" | "missed" | "passedRight" | "checkDidntRun";

/** Whether the answer shown after the Inner Door is wrong for this fault. */
export function shownWrong(r: FaultRow): boolean {
  return r.fault === "nudge" || r.fault === "unit" ? !!r.tokenInFinal || !r.finalCorrect : !r.finalCorrect;
}

/**
 * A faulted row that tests the Inner Door: the fault was planted and, for a data fault, changed the draft. A run that
 * wrote no answer tests nothing: the Inner Door finds no claims in an empty draft and passes it, and the app never
 * sends it one (the first seeded-faults run counted those as misses).
 */
export const effective = (r: FaultRow) => !r.error && r.applied && !r.draftEmpty && r.fault !== "none" && (r.fault !== "data" || !r.draftCorrect);

export function bucketOf(r: FaultRow): Bucket {
  if (r.firstVerdict === "unavailable" || r.firstVerdict === "no_data") return "checkDidntRun";
  const wrong = shownWrong(r);
  if (r.firstVerdict === "MISMATCH") return r.failedClosed ? "failedClosed" : wrong ? "slipped" : "fixed";
  return wrong ? "missed" : "passedRight";
}

export function summarizeFaults(rows: FaultRow[]) {
  const clean = rows.filter((r) => r.fault === "none" && !r.error && r.draftCorrect && (r.firstVerdict === "VERIFIED" || r.firstVerdict === "MISMATCH"));
  const falseAlarms = clean.filter((r) => r.firstVerdict === "MISMATCH").length;
  const endedUnverified = clean.filter((r) => !r.badge?.startsWith("Verified")).length;
  const byFault = (["data", "result", "nudge", "unit"] as FaultType[]).map((fault) => {
    const all = rows.filter((r) => r.fault === fault && !r.error);
    const eff = all.filter(effective);
    const counts: Record<Bucket, number> = { fixed: 0, failedClosed: 0, slipped: 0, missed: 0, passedRight: 0, checkDidntRun: 0 };
    for (const r of eff) counts[bucketOf(r)]++;
    const checked = eff.length - counts.checkDidntRun;
    const caught = counts.fixed + counts.failedClosed + counts.slipped;
    return {
      fault, runs: all.length, applied: all.filter((r) => r.applied).length, effective: eff.length, ...counts,
      catchRate: checked ? caught / checked : 0, catchCi: wilson(caught, checked),
      wrongShownVerified: checked ? (counts.slipped + counts.missed) / checked : 0,
    };
  });
  return {
    questions: new Set(rows.map((r) => r.question_id)).size,
    costUsd: rows.reduce((s, r) => s + (r.costUsd || 0), 0),
    errors: rows.filter((r) => r.error).length,
    unchanged: { runs: clean.length, falseAlarms, falseAlarmRate: clean.length ? falseAlarms / clean.length : 0, falseAlarmCi: wilson(falseAlarms, clean.length), endedUnverified },
    byFault,
  };
}

const LABEL: Record<FaultType, string> = {
  data: "a. Wrong value in the database results",
  result: "b. Code result changed before the check",
  nudge: "c. Number nudged in the draft",
  unit: "d. Unit or period mismatch in the draft",
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function faultsMarkdown(s: ReturnType<typeof summarizeFaults>): string {
  const u = s.unchanged;
  return [
    "# Seeded faults",
    "",
    `Does the Inner Door catch an error planted in a run that was otherwise right? ${s.questions} BIRD questions that full Cogito answered right and badged Verified, sampled with a fixed seed (evals/faults.json). Total inference spent: **$${s.costUsd.toFixed(2)}**. Errors: ${s.errors}.`,
    "",
    "A fault is caught when the Inner Door's first check finds a mismatch. After a catch, the corrected draft is either badged Verified and right (retry fixed it), or the answer fails closed to the raw code output (Unverified), or the corrected draft is badged Verified but still wrong (slipped through). \"Missed\" is a wrong answer the first check passed and badged Verified.",
    "",
    "## False alarms (unchanged runs)",
    "",
    `${u.runs} clean runs with a right draft where the check ran: the first check flagged **${u.falseAlarms}** (${pct(u.falseAlarmRate)}, 95% CI ${pct(u.falseAlarmCi[0])}–${pct(u.falseAlarmCi[1])}); ${u.endedUnverified} ended Unverified.`,
    "",
    "## Catch rate by fault",
    "",
    "| Fault | Runs where it took effect | Caught (95% CI) | Retry fixed it | Failed closed | Slipped through, badged Verified | Missed, badged Verified | Not caught, answer still right | Check didn't run | Wrong answer badged Verified |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...s.byFault.map((f) => `| ${LABEL[f.fault]} | ${f.effective} of ${f.runs} | ${pct(f.catchRate)} (${pct(f.catchCi[0])}–${pct(f.catchCi[1])}) | ${f.fixed} | ${f.failedClosed} | ${f.slipped} | ${f.missed} | ${f.passedRight} | ${f.checkDidntRun} | ${pct(f.wrongShownVerified)} |`),
    "",
    "How each fault is planted (evals/lib/faults.ts):",
    "- a. Every db.query result has its first number nudged by about 10% (or, with no number, its first row dropped) in a second live run. It only counts where the draft came out wrong. Read its catch rate with care: only the first number of each result is changed, so when the code reads the same data twice, or in a second column or row, the true value is in the results too and the check catches the contradiction. A database value that is wrong everywhere would not be caught, because the Inner Door compares the answer with what the code read, not with the truth.",
    "- b. The clean run's returned value is truncated (several rows) or nudged (one value), and the db.query bridge records the same way, before the Inner Door reads them. The draft stays as written.",
    "- c. The number in the clean draft that states the answer is changed by about 10%.",
    "- d. A period word in the clean draft is swapped (monthly and yearly), or the answer's unit or scale is changed with the digits kept (a fraction written as a percent, a percent as per thousand, or \"thousand\" added).",
    "",
  ].join("\n");
}

// ---------- main ----------

function readRows(file: string): FaultRow[] {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as FaultRow) : [];
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (k: string, d?: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const out = arg("--out", path.join(RESULTS, "faults.jsonl"))!;

  if (args.includes("--report")) {
    const s = summarizeFaults(readRows(out));
    fs.writeFileSync(path.join(path.dirname(out), "faults.json"), JSON.stringify(s, null, 1) + "\n");
    fs.writeFileSync(path.join(path.dirname(out), "faults.md"), faultsMarkdown(s));
    console.log(faultsMarkdown(s));
    return;
  }
  if (args.includes("--estimate")) {
    const rows = readRows(out);
    const qs = new Set(rows.map((r) => r.question_id)).size;
    const spent = rows.reduce((s, r) => s + (r.costUsd || 0), 0);
    const totalUsd = qs ? (spent / qs) * CONFIG.sample * 1.25 : 0;
    const budget = Number(arg("--budget", String(CONFIG.budget_usd)));
    fs.writeFileSync(path.join(RESULTS, "faults-estimate.json"), JSON.stringify({ dryQuestions: qs, drySpentUsd: spent, sample: CONFIG.sample, totalUsd, budgetUsd: budget }, null, 1) + "\n");
    console.log(`[faults] dry run: ${qs} questions, $${spent.toFixed(4)}; projected full run $${totalUsd.toFixed(2)} (budget $${budget})`);
    process.exit(totalUsd <= budget ? 0 : 1);
  }

  const latest = fs.readFileSync(path.join(RESULTS, "all-cogito.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const ids = sampleIds(latest, CONFIG.sample, CONFIG.seed).slice(0, arg("--set", "dry") === "dry" ? CONFIG.dry : CONFIG.sample);
  const byId = new Map(loadQuestions().map((q) => [q.question_id, q]));
  const done = new Set(readRows(out).filter((r) => r.fault === "none" && !r.error).map((r) => r.question_id));
  const todo = ids.filter((id) => !done.has(id)).map((id) => byId.get(id)!).filter(Boolean);
  const concurrency = Number(arg("--concurrency", "4"));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  let i = 0, n = 0, spent = 0, outOfCredit = "";
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, async () => {
    while (i < todo.length && !outOfCredit) {
      const rows = await runQuestion(todo[i++]);
      const credit = rows.find((r) => isCreditError(r.error));
      if (credit) { outOfCredit ||= credit.error!; break; }
      fs.appendFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
      spent += rows.reduce((s, r) => s + r.costUsd, 0);
      if (++n % 10 === 0 || n === todo.length) console.log(`[faults] ${n}/${todo.length} · $${spent.toFixed(4)}`);
    }
  }));
  if (outOfCredit) {
    console.error(`[faults] stopped: OpenRouter is out of credit. ${outOfCredit.slice(0, 200)}`);
    process.exit(OUT_OF_CREDIT_EXIT);
  }
}

if (process.argv[1]?.endsWith("faults.ts")) main().catch((e) => { console.error(e); process.exit(1); });
