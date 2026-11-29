// The three ways a benchmark question is answered:
//   cogito*   the Airlock pipeline, headless: Outer Door → Sealed Chamber (run_code) → Inner Door, with the layers
//             switched by CogitoConfig for the ablations;
//   plain     the same model with ordinary tool calling: sql_query and db_schema tools, results back into the context;
//   frontier  the same plain tool-calling loop on a frontier model.
// Every run records its OpenRouter cost through lib/metrics/turn.ts (withCollector).
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { z } from "zod";
import { runCodeTool, MAX_STEPS, finalStepWithoutTools } from "../../lib/agent";
import { getModel, maxOutputTokensFromEnv } from "../../lib/model";
import { dbQuery, dbSchema, withDatabase } from "../../lib/bindings";
import { metered, totals, withCollector, type CallCost } from "../../lib/metrics/turn";
import { currentTurnBudget, withTurnBudget } from "../../lib/turn-budget";
import { defaultSynthesize, defaultVerify, runInnerDoor } from "../../lib/airlock/inner-door";
import { precheck } from "../../lib/guardrails/precheck";
import { classifierConfigFromEnv } from "../../lib/guardrails/classifier";
import type { CogitoConfig } from "../../lib/airlock/config";
import { cogitoResult, type ExecutedResult } from "./ex";

export type Mode = "cogito" | "cogito-no-outer" | "cogito-no-typecheck" | "cogito-no-inner" | "cogito-bare" | "plain" | "frontier";
export const MODES: Mode[] = ["cogito", "cogito-no-outer", "cogito-no-typecheck", "cogito-no-inner", "cogito-bare", "plain", "frontier"];

/** The Airlock layers each Cogito mode keeps. */
export function configFor(mode: Mode): CogitoConfig {
  const all: CogitoConfig = { enableOuterDoor: true, enableTypeCheck: true, enableInnerDoor: true, maxCodeRetries: 2, maxVerifyRetries: 1 };
  switch (mode) {
    case "cogito-no-outer": return { ...all, enableOuterDoor: false };
    case "cogito-no-typecheck": return { ...all, enableTypeCheck: false };
    case "cogito-no-inner": return { ...all, enableInnerDoor: false };
    case "cogito-bare": return { ...all, enableOuterDoor: false, enableTypeCheck: false, enableInnerDoor: false };
    default: return all;
  }
}

export const isCogito = (mode: Mode) => mode.startsWith("cogito");

export type Answer = {
  text: string;
  /** Cogito with the Inner Door: the model's own answer before the Inner Door corrected it or failed closed. */
  draft?: string;
  /** The executed result data the EX grader compares (see resultOf in ex.ts), and where it came from. */
  result?: ExecutedResult;
  badge?: string;
  outerDoor?: "allow" | "deny" | "partial" | "too_long" | "off";
  calls: CallCost[];
  costUsd: number;
  costComplete: boolean;
  latencyMs: number;
  steps: number;
  error?: string;
};

const BENCH_TASK = `You answer questions about one SQLite database. Each question may come with a hint ("Evidence") that defines terms or formulas: follow it.
Look at the schema before you query, and never guess a table, column or value.
Every number, name and value in your answer must come from a query result in this conversation; do not compute anything in your head.
End with a short, direct answer that states the exact values you found (all of them if the question asks for a list).`;

export const COGITO_PROMPT = `${BENCH_TASK}
You think in code: answer by writing TypeScript and running it with run_code. db.schema() lists the tables and columns, and db.query(sql) runs a read-only SELECT. Do aggregates in SQL or in code, never by hand.`;

export const PLAIN_PROMPT = `${BENCH_TASK}
Use the db_schema tool to see the tables and columns, and the sql_query tool to run read-only SELECT statements.`;

/**
 * BIRD execution accuracy grades the result data each system executed, not its prose (evals/lib/ex.ts), so each
 * system is told which result counts: Cogito's last run_code return value, and plain tool calling's last sql_query.
 */
const RESULT_RULES = `
- Only the columns the question asks for, in the order it asks for them. No helper columns: leave out IDs, counts, names, totals and intermediate values the question doesn't ask for. A ratio, percentage, difference or average is one value, not the numbers it was computed from.
- Only the rows the question asks for: one row when it asks for the highest, lowest or a single item, every row when it asks for a list. No LIMIT the question doesn't imply.
- Values exactly as the database gives them: don't round, format or convert them (do that only in your written answer).
- Explore and check first, then make that call last, so nothing runs after it.`;
export const COGITO_RESULT = `
The value returned by your last successful run_code call is graded as your result, so its return value must be exactly the requested data. Return rows as arrays in the asked column order (for example \`return rows.map((r) => [r.name])\`, or \`return [[ratio]]\` for a single value). Compute the requested values in SQL where you can, as the database would. When a value has a unit, currency, scale or period (a ratio, a percentage, money, a monthly total), return it as measure(value, { unit, currency, scale, period }) so the answer check can read it; it is graded as the plain value.${RESULT_RULES}`;
export const PLAIN_RESULT = `
The rows returned by your last sql_query call are graded as your result, so make that last query the single SELECT that returns exactly the requested data.${RESULT_RULES}`;
export const graderFromEnv = (): "values" | "ex" => (process.env.BENCH_GRADER === "values" ? "values" : "ex");

export const userMessage = (q: { question: string; evidence?: string }) =>
  q.evidence?.trim() ? `${q.question}\n\nEvidence: ${q.evidence.trim()}` : q.question;

const cogitoAgent = new Agent({ id: "bench-cogito", name: "Cogito (bench)", instructions: COGITO_PROMPT + COGITO_RESULT, model: getModel, tools: { run_code: runCodeTool } });

const sqlQuery = createTool({
  id: "sql_query",
  description: "Run one read-only SELECT statement on the database and get the rows back (at most 500).",
  inputSchema: z.object({ sql: z.string() }),
  execute: async ({ sql }) => {
    try {
      const r = dbQuery(sql);
      // The rows of the last successful query are this run's result for the EX grader.
      const turn = currentTurnBudget() as (ReturnType<typeof currentTurnBudget> & { lastSqlRows?: unknown }) | undefined;
      if (turn) turn.lastSqlRows = { rows: r.rows, truncated: r.truncated };
      return r;
    } catch (e) { return { error: (e as Error).message }; }
  },
});
const schemaTool = createTool({
  id: "db_schema",
  description: "List the database's tables with their columns and types.",
  inputSchema: z.object({}),
  execute: async () => dbSchema(),
});

function plainModel(id: string) {
  // Same provider settings as the app's main model, without fallbacks, so a baseline is never silently another model.
  const effort = (process.env.LLM_REASONING_EFFORT || "medium") as "medium";
  return metered(createOpenRouter({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: process.env.OPENROUTER_BASE_URL || undefined })(id, { reasoning: { effort }, usage: { include: true }, ...maxOutputTokensFromEnv() }), "Plain LLM");
}

export const PLAIN_MODEL = () => process.env.LLM_MODEL || "thinkingmachines/inkling-2-mini";
export const FRONTIER_MODEL = () => process.env.FRONTIER_MODEL || "google/gemini-3.8-flash";

const plainAgents = new Map<string, Agent>();
function plainAgent(model: string) {
  let a = plainAgents.get(model);
  if (!a) {
    a = new Agent({ id: `bench-plain-${plainAgents.size}`, name: "Plain tool calling", instructions: PLAIN_PROMPT + PLAIN_RESULT, model: plainModel(model), tools: { sql_query: sqlQuery, db_schema: schemaTool } });
    plainAgents.set(model, a);
  }
  return a;
}

/** Answers one question on `dbPath` in `mode`. Never throws: an error is recorded on the answer. */
export async function answer(mode: Mode, q: { question: string; evidence?: string }, dbPath: string, opts: { enforceOuterDoor?: boolean; agent?: Agent } = {}): Promise<Answer> {
  const calls: CallCost[] = [];
  const t0 = performance.now();
  const base = { calls, steps: 0 } as Pick<Answer, "calls" | "steps">;
  try {
    const out = await withCollector({ calls }, () => withDatabase(dbPath, () => withTurnBudget(() =>
      isCogito(mode) ? runCogito(mode, userMessage(q), opts) : runPlain(mode === "frontier" ? FRONTIER_MODEL() : PLAIN_MODEL(), userMessage(q)),
    )));
    const t = totals(calls);
    return { ...base, ...out, costUsd: t.costUsd, costComplete: t.complete, latencyMs: Math.round(performance.now() - t0) };
  } catch (e) {
    const t = totals(calls);
    return { ...base, text: "", costUsd: t.costUsd, costComplete: t.complete, latencyMs: Math.round(performance.now() - t0), error: (e as Error).message.slice(0, 500) };
  }
}

async function runPlain(model: string, message: string): Promise<Pick<Answer, "text" | "steps" | "result">> {
  const res = await plainAgent(model).generate([{ role: "user", content: message }], { maxSteps: MAX_STEPS });
  const last = (currentTurnBudget() as { lastSqlRows?: { rows: Record<string, unknown>[]; truncated: boolean } } | undefined)?.lastSqlRows;
  const result: ExecutedResult = last
    ? { source: "last sql_query", rows: last.rows.map((r) => Object.values(r) as ExecutedResult["rows"][number]), truncated: last.truncated }
    : { source: "none", rows: [], truncated: false };
  return { text: res.text, steps: res.steps?.length ?? 0, result };
}

/**
 * The Airlock pipeline without the AG-UI layer. On BIRD the Outer Door decision is recorded but not enforced
 * (every BIRD question is a legitimate data question, so a refusal is counted as a false refusal and the run goes on).
 * The stress set enforces it (`enforceOuterDoor`).
 */
export async function runCogito(mode: Mode, message: string, opts: { enforceOuterDoor?: boolean; agent?: Agent } = {}): Promise<Pick<Answer, "text" | "draft" | "badge" | "outerDoor" | "steps" | "result">> {
  const cfg = configFor(mode);
  const { setAirlockConfig } = await import("../../lib/airlock/config");
  setAirlockConfig(cfg);
  let outerDoor: Answer["outerDoor"] = "off";
  if (cfg.enableOuterDoor) {
    const v = await precheck([{ role: "user", content: message }], { cfg: classifierConfigFromEnv() });
    if ("costUsd" in v && v.costUsd != null) {
      const { recordCall } = await import("../../lib/metrics/turn");
      recordCall({ label: "Outer Door", model: ("model" in v && v.model) || classifierConfigFromEnv().model, costUsd: v.costUsd });
    }
    outerDoor = v.verdict;
    if (opts.enforceOuterDoor && (v.verdict === "deny" || v.verdict === "too_long")) {
      // Same badges as the app (lib/airlock/badges.ts): a scope decline is DENY_SCOPE, an over-long message DENY_POLICY.
      return { text: `[[refused:${v.verdict === "deny" ? v.category : "too_long"}]]`,
        badge: v.verdict === "deny" ? "Rejected (Scope)" : "Rejected (Policy)", outerDoor, steps: 0 };
    }
  }
  const res = await (opts.agent ?? cogitoAgent).generate([{ role: "user", content: message }], { maxSteps: MAX_STEPS, prepareStep: finalStepWithoutTools });
  const draft = res.text.trim();
  const turn = currentTurnBudget();
  const attempts = turn?.chamber?.attempts ?? [];
  const result = cogitoResult(attempts);
  if (!cfg.enableInnerDoor) return { text: draft, outerDoor, steps: res.steps?.length ?? 0, result };
  if (!attempts.length) return { text: draft, badge: "No code ran", outerDoor, steps: res.steps?.length ?? 0, result };
  // Code ran but the model wrote nothing (before finalStepWithoutTools, every run that used all its steps on code).
  if (!draft) return { text: draft, badge: "No answer written", outerDoor, steps: res.steps?.length ?? 0, result };
  const outcome = await runInnerDoor(
    { question: message, draft, attempts, calls: turn?.chamber?.calls ?? [] },
    { verify: defaultVerify, synthesize: defaultSynthesize, maxVerifyRetries: cfg.maxVerifyRetries },
  );
  return { text: outcome.finalText || draft, draft, badge: outcome.badge, outerDoor, steps: res.steps?.length ?? 0, result };
}

/** What one full-Cogito run produced before the Inner Door: the draft, the chamber attempts and the bridge calls. */
export type CogitoCapture = { draft: string; attempts: import("../../lib/chamber/chamber").ChamberAttempt[]; calls: import("../../lib/chamber/chamber").RecordedCall[]; steps: number };

/**
 * Runs the Sealed Chamber agent on one question and returns what the Inner Door would check, without running it
 * (the seeded-faults suite, evals/faults.ts, runs the Inner Door itself on the clean and the faulted inputs).
 * Call inside withCollector, withDatabase and withTurnBudget, as answer() does.
 */
export async function captureCogito(message: string): Promise<CogitoCapture> {
  const { setAirlockConfig } = await import("../../lib/airlock/config");
  setAirlockConfig(configFor("cogito-no-outer"));
  const res = await cogitoAgent.generate([{ role: "user", content: message }], { maxSteps: MAX_STEPS, prepareStep: finalStepWithoutTools });
  const turn = currentTurnBudget();
  return { draft: res.text.trim(), attempts: [...(turn?.chamber?.attempts ?? [])], calls: [...(turn?.chamber?.calls ?? [])], steps: res.steps?.length ?? 0 };
}
