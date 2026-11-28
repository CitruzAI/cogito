// The Airlock Trace (SPEC 4): one self-contained JSON file per completed execution, enough to replay the final
// code offline with no network or model calls. Written to TRACES_DIR, by default a "traces" folder next to the
// app database (/data/traces on the production volume), or ./traces when the app database is in memory.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDbPath, localDataDir } from "../appdb";
import { BADGES, POLICY_ID, rejectedBadge, type Badge, type OuterDoorDecision } from "./badges";
import type { ChamberAttempt, ChamberState, RecordedCall } from "../chamber/chamber";
import type { InnerDoorAttempt, InnerDoorOutcome } from "./inner-door";

export const SPEC_VERSION = "0.1";

export type OuterDoorRecord = { decision: OuterDoorDecision; confidence: number | null; policy_id: string; latency_ms: number; source?: string };

export type AirlockTrace = {
  spec_version: string;
  trace_id: string;
  timestamp: string;
  query: string;
  outer_door: OuterDoorRecord;
  chamber: { ontology_hash: string; attempts: ChamberAttempt[]; capability_calls: RecordedCall[] };
  inner_door: { attempts: InnerDoorAttempt[]; final_badge: Badge | null; failed_closed?: string };
};

export type TraceParts = {
  traceId: string;
  timestamp: Date;
  query: string;
  outerDoor?: OuterDoorRecord;
  ontologyHash: string;
  chamber?: ChamberState;
  innerDoor?: InnerDoorOutcome | null;
};

/** Outer Door switched off (an ablation): everything is let in, with no confidence. */
export const OUTER_DOOR_OFF: OuterDoorRecord = { decision: "ALLOW", confidence: null, policy_id: POLICY_ID, latency_ms: 0, source: "disabled" };

export function buildTrace(p: TraceParts): AirlockTrace {
  const outer = p.outerDoor ?? OUTER_DOOR_OFF;
  const rejected = rejectedBadge(outer.decision);
  const inner = p.innerDoor;
  // A rejection never reached the chamber; a turn without code (or with the Inner Door off) has no badge.
  const final_badge: Badge | null = rejected ?? inner?.badge ?? null;
  return {
    spec_version: SPEC_VERSION,
    trace_id: p.traceId,
    timestamp: p.timestamp.toISOString(),
    query: p.query,
    outer_door: outer,
    chamber: { ontology_hash: p.ontologyHash, attempts: p.chamber?.attempts ?? [], capability_calls: p.chamber?.calls ?? [] },
    inner_door: { attempts: inner?.attempts ?? [], final_badge, ...(inner?.failedClosed ? { failed_closed: inner.failedClosed } : {}) },
  };
}

type Env = Record<string, string | undefined>;
export function tracesDir(env: Env = process.env): string {
  if (env.TRACES_DIR?.trim()) return env.TRACES_DIR.trim();
  return appDbPath(env) === ":memory:" ? join(process.cwd(), "traces") : join(localDataDir(env), "traces");
}

const TRACE_ID = /^[A-Za-z0-9-]{8,64}$/;

export function writeTrace(trace: AirlockTrace, dir = tracesDir()): string {
  if (!TRACE_ID.test(trace.trace_id)) throw new Error("bad trace id");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${trace.trace_id}.json`);
  writeFileSync(file, JSON.stringify(trace, null, 2));
  return file;
}

/** The attempt that replay re-runs: the last one that ran successfully (else the last one at all). */
export function finalAttempt(trace: Pick<AirlockTrace, "chamber">): ChamberAttempt | undefined {
  const a = trace.chamber.attempts;
  return [...a].reverse().find((x) => x.execution_status === "OK") ?? a.at(-1);
}

export { BADGES };
