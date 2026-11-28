// Offline replay of an Airlock Trace (SPEC 4): every Capability Bridge is stubbed with its recorded response, the
// final code is re-run in a fresh QuickJS-WASM runtime, and its stdout must equal the recorded stdout exactly.
// No network, database, file or model call is made.
import { readFileSync } from "node:fs";
import { runCode } from "../sandbox";
import { stdoutOf } from "../chamber/chamber";
import { finalAttempt, type AirlockTrace } from "./trace";

export type ReplayResult = { ok: boolean; expected: string; actual: string; diff: string; durationMs: number; error?: string };

/** Line diff: "-" for recorded lines, "+" for replayed lines, unchanged lines kept for context. */
export function lineDiff(expected: string, actual: string): string {
  const a = expected.split("\n");
  const b = actual.split("\n");
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) { out.push(`  ${a[i]}`); continue; }
    if (i < a.length) out.push(`- ${a[i]}`);
    if (i < b.length) out.push(`+ ${b[i]}`);
  }
  return out.join("\n");
}

export async function replayTrace(trace: AirlockTrace): Promise<ReplayResult> {
  const t0 = performance.now();
  const final = finalAttempt(trace);
  if (!final) return { ok: false, expected: "", actual: "", diff: "", durationMs: 0, error: "the trace has no chamber attempt to replay" };
  if (final.execution_status !== "OK") return { ok: false, expected: final.stdout, actual: "", diff: "", durationMs: 0, error: `the final attempt did not run (${final.execution_status})` };
  const calls = trace.chamber.capability_calls.filter((c) => c.attempt === final.attempt);
  const r = await runCode(final.code, { replay: { calls } });
  const actual = stdoutOf(r);
  const ok = r.ok && actual === final.stdout;
  return {
    ok, expected: final.stdout, actual, diff: ok ? "" : lineDiff(final.stdout, actual),
    durationMs: Math.round(performance.now() - t0), ...(r.ok ? {} : { error: r.error }),
  };
}

export function readTrace(path: string): AirlockTrace {
  const t = JSON.parse(readFileSync(path, "utf8")) as AirlockTrace;
  if (!t || typeof t !== "object" || !t.chamber || !Array.isArray(t.chamber.attempts)) throw new Error(`${path} is not an Airlock Trace`);
  return t;
}

const USAGE = "Usage: cogito replay <path-to-trace.json>";

/** `cogito replay <trace.json>`: exit code 0 when the replayed stdout matches exactly, 1 otherwise. */
export async function main(argv: string[], out: (s: string) => void = console.log, err: (s: string) => void = console.error): Promise<number> {
  const [cmd, path] = argv;
  if (cmd !== "replay" || !path) { err(USAGE); return 2; }
  let trace: AirlockTrace;
  try { trace = readTrace(path); } catch (e) { err(`cogito replay: ${(e as Error).message}`); return 1; }
  const r = await replayTrace(trace);
  if (r.ok) {
    out(`OK ${trace.trace_id}: stdout matches (${r.expected.length} chars, ${r.durationMs} ms, ${trace.chamber.capability_calls.length} recorded bridge calls, no network)`);
    return 0;
  }
  err(`MISMATCH ${trace.trace_id}${r.error ? `: ${r.error}` : ""}`);
  if (r.diff) err(r.diff);
  return 1;
}
