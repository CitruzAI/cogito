// The Sealed Chamber's loop (SPEC 3.2). Each run_code call is one attempt:
//   1. static type check against the ontology (when enableTypeCheck): on failure the code never enters
//      QuickJS-WASM, and the exact compiler errors go back to the model so it can fix the code;
//   2. after maxCodeRetries failed type checks in a row, the chamber closes for the rest of the turn (bounded);
//   3. code that passes runs in a fresh QuickJS-WASM runtime.
// Every attempt is recorded in the turn's state, for the Inner Door and the Airlock Trace.
import { bindingTypes } from "../bindings";
import { airlockConfig, type CogitoConfig } from "../airlock/config";
import { currentTurnBudget } from "../turn-budget";
import { runCode, type CapabilityCall, type RunOptions, type RunResult } from "../sandbox";
import { formatTypeErrors, typecheck, type TypecheckError } from "./typecheck";

export type ExecutionStatus = "OK" | "ERROR" | "TYPE_ERROR";
export type ChamberAttempt = {
  attempt: number;
  code: string;
  typecheck_passed: boolean;
  typecheck_errors: TypecheckError[];
  execution_status: ExecutionStatus;
  stdout: string;
  latency_ms: number;
};
/** A bridge call, tagged with the attempt that made it. */
export type RecordedCall = CapabilityCall & { attempt: number };
export type ChamberState = { attempts: ChamberAttempt[]; calls: RecordedCall[]; typeFailures: number; closed: boolean };

/** What the chamber printed: console lines, then the returned value as JSON. Replay compares exactly this. */
export function stdoutOf(r: RunResult): string {
  return r.ok ? [...r.logs, JSON.stringify(r.result ?? null)].join("\n") : "";
}

export type ChamberDeps = {
  config?: Pick<CogitoConfig, "enableTypeCheck" | "maxCodeRetries">;
  ontology?: string;
  exec?: (code: string, opts: RunOptions) => Promise<RunResult>;
  typecheck?: typeof typecheck;
  state?: ChamberState;
  now?: () => number;
};

export const CHAMBER_CLOSED =
  "The code was not run: it failed the type check too many times in a row for this question. Do not call run_code again; tell the user you couldn't compute this.";

export async function runChamber(code: string, opts: RunOptions = {}, deps: ChamberDeps = {}): Promise<RunResult> {
  const config = deps.config ?? airlockConfig();
  const now = deps.now ?? (() => performance.now());
  const turn = currentTurnBudget();
  const state = deps.state ?? (turn ? (turn.chamber ??= newChamberState()) : newChamberState());
  const t0 = now();
  if (state.closed) return { ok: false, error: CHAMBER_CLOSED, logs: [], durationMs: 0 };

  const attempt = state.attempts.length + 1;
  if (config.enableTypeCheck) {
    let tc: ReturnType<typeof typecheck>;
    try {
      tc = (deps.typecheck ?? typecheck)(code, deps.ontology ?? bindingTypes());
    } catch (e) {
      // The checker itself broke (our bug, not the model's). Fail closed: the code doesn't run unchecked, and the
      // tool still returns a normal result, never an exception.
      console.error("[typecheck] checker failed:", (e as Error).message);
      return { ok: false, error: "The type checker isn't available right now, so the code was not run. Tell the user you couldn't compute this.", logs: [], durationMs: Math.round(now() - t0) };
    }
    if (!tc.ok) {
      state.typeFailures++;
      const left = config.maxCodeRetries - state.typeFailures + 1;
      if (left <= 0) state.closed = true;
      const latency = Math.round(now() - t0);
      state.attempts.push({ attempt, code, typecheck_passed: false, typecheck_errors: tc.errors, execution_status: "TYPE_ERROR", stdout: "", latency_ms: latency });
      const tail = left > 0
        ? `Fix the code and call run_code again (${left} ${left === 1 ? "try" : "tries"} left).`
        : CHAMBER_CLOSED;
      return { ok: false, error: `Type check failed, so the code did not run:\n${formatTypeErrors(tc.errors)}\n${tail}`, logs: [], durationMs: latency };
    }
  }
  state.typeFailures = 0;
  const onCall = (c: CapabilityCall) => { state.calls.push({ ...c, attempt }); opts.onCall?.(c); };
  const r = await (deps.exec ?? runCode)(code, { ...opts, onCall });
  state.attempts.push({
    attempt, code, typecheck_passed: config.enableTypeCheck, typecheck_errors: [],
    execution_status: r.ok ? "OK" : "ERROR", stdout: stdoutOf(r), latency_ms: Math.round(now() - t0),
  });
  return r;
}

export const newChamberState = (): ChamberState => ({ attempts: [], calls: [], typeFailures: 0, closed: false });
