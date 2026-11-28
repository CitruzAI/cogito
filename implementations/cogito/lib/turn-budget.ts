// Per-request (= per user turn) state, carried with AsyncLocalStorage so the run_code tool can see it.
// The AG-UI scope guard opens one per agent run; every run_code call in that run, across all MAX_STEPS model
// steps, shares it: the web-search budget and the Airlock chamber's attempts for this turn.
// Outside a turn (tests, scripts) callers get a fresh state per call.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ChamberState } from "./chamber/chamber";
import type { OuterDoorRecord } from "./airlock/trace";
import type { InnerDoorOutcome } from "./airlock/inner-door";

export type TurnBudget = {
  searches: number;
  /** Set by the Airlock trace recorder at the start of the turn. */
  traceId?: string;
  outerDoor?: OuterDoorRecord;
  chamber?: ChamberState;
  /** null: the Inner Door was on but had nothing to check (no code ran). */
  innerDoor?: InnerDoorOutcome | null;
};

const als = new AsyncLocalStorage<TurnBudget>();

/** Runs `fn` with a fresh turn state, unless one is already open (then it is reused). */
export function withTurnBudget<T>(fn: () => T): T {
  if (als.getStore()) return fn();
  return als.run({ searches: 0 }, fn);
}

export function currentTurnBudget(): TurnBudget | undefined {
  return als.getStore();
}
