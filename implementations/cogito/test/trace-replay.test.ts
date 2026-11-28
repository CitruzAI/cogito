// Phase 4: every turn writes an Airlock Trace, and `cogito replay` re-runs its final code offline with the
// recorded bridge responses, exiting 0 on an exact stdout match and 1 with a diff otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { firstValueFrom, Observable, toArray } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { airlockTraceMiddleware, innerDoorMiddleware } from "../lib/airlock/middleware";
import { scopeGuard } from "../lib/guardrails/middleware";
import { runChamber } from "../lib/chamber/chamber";
import { lineDiff, main, replayTrace } from "../lib/airlock/replay";
import { buildTrace, finalAttempt, writeTrace, type AirlockTrace } from "../lib/airlock/trace";
import { BADGES } from "../lib/airlock/badges";
import { BINDING_TYPES, WEB_SEARCH_TYPES } from "../lib/bindings";
import { FILES_TYPES } from "../lib/files/binding";
import { configureWebSearchForTests, SearchCap } from "../lib/websearch";
import { ontologyHash } from "../lib/chamber/typecheck";

const ONTOLOGY = `${BINDING_TYPES}\n${FILES_TYPES}\n${WEB_SEARCH_TYPES}`;
const ev = (e: Record<string, unknown>) => e as unknown as BaseEvent;
const input = (q: string) => ({ threadId: "t", runId: "r", messages: [{ id: "u", role: "user", content: q }], tools: [], context: [], state: {}, forwardedProps: {} }) as unknown as RunAgentInput;

// The query's code: a DB aggregate (trusted), a web search (tainted, mocked) and a log line.
const CODE = `
const genres = db.query("SELECT g.Name AS genre, COUNT(*) AS tracks FROM Track t JOIN Genre g ON g.GenreId = t.GenreId GROUP BY g.Name ORDER BY tracks DESC LIMIT 3").rows;
const s = await web.search("Rock music genre history", ["rock music origins"]);
console.log("top genre", genres[0].genre);
return { genres, firstSource: s.results[0]?.url ?? null };`;

/** A fake agent turn: one run_code call through the real chamber (type check + QuickJS-WASM), then an answer. */
const agent = {
  run: () => new Observable<BaseEvent>((s) => {
    s.next(ev({ type: EventType.RUN_STARTED }));
    s.next(ev({ type: EventType.TOOL_CALL_START, toolCallId: "c1", toolCallName: "run_code" }));
    runChamber(`return db.query(42);`, {}, { config: { enableTypeCheck: true, maxCodeRetries: 2 }, ontology: ONTOLOGY }) // fails the type check first
      .then(() => runChamber(CODE, {}, { config: { enableTypeCheck: true, maxCodeRetries: 2 }, ontology: ONTOLOGY }))
      .then((r) => {
        s.next(ev({ type: EventType.TOOL_CALL_END, toolCallId: "c1" }));
        s.next(ev({ type: EventType.TOOL_CALL_RESULT, toolCallId: "c1", content: JSON.stringify(r) }));
        s.next(ev({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m", role: "assistant", delta: "Rock has the most tracks." }));
        s.next(ev({ type: EventType.RUN_FINISHED }));
        s.complete();
      }, (e) => s.error(e));
  }),
} as unknown as AbstractAgent;

/** Runs the Airlock middleware chain around `next`, writing traces to `dir`. */
async function runTurn(dir: string, q: string, next: AbstractAgent, verdict: "allow" | "deny" = "allow") {
  const written: string[] = [];
  const trace = airlockTraceMiddleware({ write: (t) => { written.push(writeTrace(t, dir)); }, ontology: () => ONTOLOGY });
  const outer = scopeGuard(async () => (verdict === "allow"
    ? { verdict: "allow", source: "classifier", confidence: 0.96, ms: 12 }
    : { verdict: "deny", category: "finance", source: "classifier", confidence: 0.93, ms: 9 }), () => {}, () => ({ enableOuterDoor: true }));
  const inner = innerDoorMiddleware("o", {
    config: () => ({ enableInnerDoor: true, maxVerifyRetries: 1 }),
    verify: async () => ({ verdict: "VERIFIED", confidence: 0.98, mismatches: [] }), synthesize: async () => "", save: () => {},
  });
  // Compose like AbstractAgent.use: trace -> outer -> inner -> agent.
  const chain = { run: (i: RunAgentInput) => trace(i, { run: (j: RunAgentInput) => outer(j, { run: (k: RunAgentInput) => inner(k, next) } as unknown as AbstractAgent) } as unknown as AbstractAgent) };
  const events = await firstValueFrom(chain.run(input(q)).pipe(toArray()));
  return { events, written };
}

function withMockedSearch<T>(fn: () => Promise<T>) {
  configureWebSearchForTests({ apiKey: "k", cap: new SearchCap(10), fetch: async () => new Response(JSON.stringify({ results: [{ title: "Rock", url: "https://example.org/rock", excerpts: ["Rock began in the 1950s."] }] }), { status: 200 }) });
  return fn().finally(() => configureWebSearchForTests("reset"));
}

test("trace: a mocked query writes a SPEC-shaped trace, and it replays offline in <500ms with exit 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "airlock-"));
  const { written } = await withMockedSearch(() => runTurn(dir, "Which genre has the most tracks, and where did rock start?", agent));
  assert.equal(written.length, 1);
  const trace = JSON.parse(readFileSync(written[0], "utf8")) as AirlockTrace;

  assert.equal(trace.spec_version, "0.1");
  assert.match(trace.trace_id, /^[0-9a-f-]{36}$/);
  assert.equal(trace.query, "Which genre has the most tracks, and where did rock start?");
  assert.deepEqual(trace.outer_door, { decision: "ALLOW", confidence: 0.96, policy_id: "cogito-scope-v1", latency_ms: 12, source: "classifier" });
  assert.equal(trace.chamber.ontology_hash, ontologyHash(ONTOLOGY));
  assert.deepEqual(trace.chamber.attempts.map((a) => [a.attempt, a.typecheck_passed, a.execution_status]), [[1, false, "TYPE_ERROR"], [2, true, "OK"]]);
  assert.match(trace.chamber.attempts[0].typecheck_errors[0].message, /TS2345/);
  assert.deepEqual(trace.chamber.capability_calls.map((c) => [c.bridge, c.provenance, c.attempt]), [["db.query", "trusted_internal", 2], ["web.search", "tainted_web", 2]]);
  assert.ok(trace.chamber.capability_calls.every((c) => c.latency_ms >= 0 && c.timestamp && c.response !== undefined));
  assert.equal(trace.inner_door.final_badge, BADGES.verifiedWeb);
  assert.equal(trace.inner_door.attempts[0].verdict, "VERIFIED");
  assert.match(finalAttempt(trace)!.stdout, /^top genre Rock\n\{"genres":\[\{"genre":"Rock","tracks":1297\}/);

  // Offline: no network at all during replay.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("network used during replay"); }) as typeof fetch;
  try {
    const lines: string[] = [];
    const t0 = performance.now();
    const code = await main(["replay", written[0]], (s) => lines.push(s), (s) => lines.push(s));
    const ms = performance.now() - t0;
    assert.equal(code, 0, lines.join("\n"));
    assert.ok(ms < 500, `replay took ${Math.round(ms)} ms`);
    assert.match(lines[0], /^OK .*stdout matches/);
  } finally { globalThis.fetch = realFetch; }
});

test("replay: a changed recorded response makes stdout differ: exit 1 with a diff", async () => {
  const dir = mkdtempSync(join(tmpdir(), "airlock-"));
  const { written } = await withMockedSearch(() => runTurn(dir, "q", agent));
  const trace = JSON.parse(readFileSync(written[0], "utf8")) as AirlockTrace;
  const db = trace.chamber.capability_calls.find((c) => c.bridge === "db.query")!;
  (db.response as { rows: { genre: string }[] }).rows[0].genre = "Polka";
  const tampered = join(dir, "tampered.json");
  writeFileSync(tampered, JSON.stringify(trace));
  const lines: string[] = [];
  assert.equal(await main(["replay", tampered], (s) => lines.push(s), (s) => lines.push(s)), 1);
  assert.match(lines.join("\n"), /MISMATCH[\s\S]*- top genre Rock\n\+ top genre Polka/);
});

test("replay: a bridge call that was never recorded fails loudly instead of reaching the outside", async () => {
  const trace = buildTrace({ traceId: "00000000-0000-4000-8000-000000000001", timestamp: new Date(), query: "q", ontologyHash: "sha256:x",
    chamber: { attempts: [{ attempt: 1, code: `return db.query("SELECT 1 AS n").rows[0].n;`, typecheck_passed: true, typecheck_errors: [], execution_status: "OK", stdout: "1", latency_ms: 1 }], calls: [], typeFailures: 0, closed: false } });
  const r = await replayTrace(trace);
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /replay: no recorded response for db\.query/);
});

test("trace: an Outer Door rejection writes a trace with no chamber work and Rejected (Scope)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "airlock-"));
  let ran = false;
  const never = { run: () => { ran = true; return new Observable<BaseEvent>((s) => s.complete()); } } as unknown as AbstractAgent;
  const { written, events } = await runTurn(dir, "should I buy Tesla stock?", never, "deny");
  assert.equal(ran, false);
  assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
  const trace = JSON.parse(readFileSync(written[0], "utf8")) as AirlockTrace;
  assert.equal(trace.outer_door.decision, "DENY_SCOPE");
  assert.equal(trace.outer_door.confidence, 0.93);
  assert.deepEqual(trace.chamber.attempts, []);
  assert.deepEqual(trace.chamber.capability_calls, []);
  assert.equal(trace.inner_door.final_badge, BADGES.rejectedScope);
  assert.deepEqual(readdirSync(dir), [`${trace.trace_id}.json`]);
});

test("cli: npx cogito replay runs from the package bin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "airlock-"));
  const { written } = await withMockedSearch(() => runTurn(dir, "q", agent));
  const out = execFileSync(process.execPath, ["bin/cogito.mjs", "replay", written[0]], { encoding: "utf8" });
  assert.match(out, /^OK /);
  let code = 0;
  try { execFileSync(process.execPath, ["bin/cogito.mjs", "nope"], { encoding: "utf8", stdio: "pipe" }); } catch (e) { code = (e as { status: number }).status; }
  assert.equal(code, 2);
  assert.equal(lineDiff("a\nb", "a\nc"), "  a\n- b\n+ c");
});
