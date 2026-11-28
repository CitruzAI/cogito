// Phase 3: the Inner Door retries once with the exact mismatches, then fails closed; tainted bridges downgrade
// the badge; bridge calls are recorded with provenance on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstValueFrom, Observable, toArray } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { rawDataAnswer, runInnerDoor, toVerifyResult, type SynthesizeInput, type Verify, type VerifyInput } from "../lib/airlock/inner-door";
import { innerDoorMiddleware } from "../lib/airlock/middleware";
import { rewriteFinalText, saveShownAnswer, type StoredMessage } from "../lib/airlock/history";
import { BADGES } from "../lib/airlock/badges";
import { newChamberState, runChamber, type ChamberAttempt, type RecordedCall } from "../lib/chamber/chamber";
import { provenanceOf, runCode, type CapabilityCall } from "../lib/sandbox";
import { withTurnBudget, currentTurnBudget } from "../lib/turn-budget";
import { BINDING_TYPES, WEB_SEARCH_TYPES } from "../lib/bindings";
import { FILES_TYPES } from "../lib/files/binding";
import { configureWebSearchForTests, SearchCap } from "../lib/websearch";

const attempt = (stdout: string, n = 1): ChamberAttempt => ({ attempt: n, code: "return 1;", typecheck_passed: true, typecheck_errors: [], execution_status: "OK", stdout, latency_ms: 3 });
const call = (bridge: string): RecordedCall => ({ bridge, provenance: provenanceOf(bridge), args: [], response: [], latency_ms: 1, timestamp: "2026-11-28T00:00:00Z", attempt: 1 });
const verified = { verdict: "VERIFIED" as const, confidence: 0.97, mismatches: [] };
const mismatch = (m: string) => ({ verdict: "MISMATCH" as const, confidence: 0.4, mismatches: [m] });

/** A verifier that answers from a script and records what it was asked. */
function scripted(...answers: Awaited<ReturnType<Verify>>[]) {
  const seen: VerifyInput[] = [];
  return { seen, verify: async (i: VerifyInput) => { seen.push(i); return answers[Math.min(seen.length - 1, answers.length - 1)]; } };
}
const base = { question: "How many artists?", draft: "There are 275 artists.", attempts: [attempt("275")], calls: [call("db.query")] };

test("inner door: a clean pass shows the draft as Verified (Internal)", async () => {
  const v = scripted(verified);
  let synth = 0;
  const o = await runInnerDoor(base, { verify: v.verify, synthesize: async () => { synth++; return ""; }, maxVerifyRetries: 1 });
  assert.equal(o.finalText, base.draft);
  assert.equal(o.badge, BADGES.verifiedInternal);
  assert.equal(synth, 0);
  assert.deepEqual(o.attempts, [{ attempt: 1, draft_answer: base.draft, verdict: "VERIFIED", confidence: 0.97, mismatches: [] }]);
  assert.deepEqual(v.seen[0].chamberStdout, ["275"]);
  assert.equal(v.seen[0].recordedBridgeCalls.length, 1);
});

test("inner door: one mismatch is fed back once and the corrected draft is shown", async () => {
  const v = scripted(mismatch('"There are 300 artists." conflicts with the code results'), verified);
  const asked: SynthesizeInput[] = [];
  const o = await runInnerDoor({ ...base, draft: "There are 300 artists." }, {
    verify: v.verify, synthesize: async (i) => { asked.push(i); return "There are 275 artists."; }, maxVerifyRetries: 1,
  });
  assert.equal(o.finalText, "There are 275 artists.");
  assert.equal(o.badge, BADGES.verifiedInternal);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].mismatches, ['"There are 300 artists." conflicts with the code results']);
  assert.equal(asked[0].draftAnswer, "There are 300 artists.");
  assert.deepEqual(asked[0].evidence, [{ ok: true, result: { stdout: "275" } }], "the synthesizer never sees raw bridge payloads");
  assert.deepEqual(o.attempts.map((a) => a.verdict), ["MISMATCH", "VERIFIED"]);
  assert.equal(o.failedClosed, undefined);
});

test("inner door: a second mismatch fails closed with the raw chamber output", async () => {
  const v = scripted(mismatch("a"), mismatch("b"));
  let synth = 0;
  const o = await runInnerDoor({ ...base, draft: "There are 300 artists." }, { verify: v.verify, synthesize: async () => { synth++; return "There are 301 artists."; }, maxVerifyRetries: 1 });
  assert.equal(synth, 1);
  assert.equal(o.badge, BADGES.unverified);
  assert.equal(o.failedClosed, "mismatch");
  assert.ok(!o.finalText.includes("301") && !o.finalText.includes("300"), "no unverified prose");
  assert.match(o.finalText, /raw data[\s\S]*```json\n275\n```/);
  assert.equal(o.finalText, rawDataAnswer(base.attempts, "mismatch"));
});

test("inner door: maxVerifyRetries 0 fails closed on the first mismatch; an unavailable check fails closed too", async () => {
  const o = await runInnerDoor(base, { verify: scripted(mismatch("a")).verify, synthesize: async () => "x", maxVerifyRetries: 0 });
  assert.equal(o.failedClosed, "mismatch");
  const u = await runInnerDoor(base, { verify: async () => ({ unavailable: "timeout" }), synthesize: async () => "x", maxVerifyRetries: 1 });
  assert.equal(u.badge, BADGES.unverified);
  assert.equal(u.failedClosed, "unavailable");
  assert.match(u.finalText, /couldn't check/);
});

test("inner door: tainted bridge calls downgrade the badge (web > upload > internal)", async () => {
  for (const [calls, badge] of [
    [["db.query", "web.search"], BADGES.verifiedWeb],
    [["db.query", "files.query"], BADGES.verifiedUpload],
    [["files.rows", "web.search"], BADGES.verifiedWeb],
  ] as const) {
    const o = await runInnerDoor({ ...base, calls: calls.map(call) }, { verify: scripted(verified).verify, synthesize: async () => "", maxVerifyRetries: 1 });
    assert.equal(o.badge, badge, calls.join("+"));
  }
});

test("inner door: the answer check's statuses map to VERIFIED / MISMATCH", () => {
  const claims = [{ claim: "A is 1", verdict: "supported" as const, confidence: 0.9 }, { claim: "B is 2", verdict: "contradicted" as const, confidence: 0.8 }];
  assert.deepEqual(toVerifyResult({ status: "partly", confidence: 0.85, claims, skippedClaims: 0 }), { verdict: "MISMATCH", confidence: 0.85, mismatches: ['"B is 2" conflicts with the code results'] });
  assert.equal((toVerifyResult({ status: "verified", confidence: 0.95, claims, skippedClaims: 0 }) as { verdict: string }).verdict, "VERIFIED");
  assert.equal((toVerifyResult({ status: "no_claims" }) as { verdict: string }).verdict, "VERIFIED");
  assert.deepEqual(toVerifyResult({ status: "not_checked", reason: "limit" }), { unavailable: "limit" });
});

// ---------- provenance recorded on the host ----------

test("bridges: every call is recorded with provenance, args and response", async () => {
  assert.equal(provenanceOf("db.query"), "trusted_internal");
  assert.equal(provenanceOf("api.weather"), "trusted_internal");
  assert.equal(provenanceOf("web.search"), "tainted_web");
  assert.equal(provenanceOf("files.rows"), "tainted_upload");
  const calls: CapabilityCall[] = [];
  const r = await runCode(`const n = db.query("SELECT COUNT(*) AS n FROM Artist").rows[0].n; try { db.query("DELETE FROM Artist"); } catch {} return n;`, { onCall: (c) => calls.push(c) });
  assert.equal(r.ok && r.result, 275);
  assert.equal(calls.length, 2);
  assert.deepEqual([calls[0].bridge, calls[0].provenance, calls[0].args, calls[0].response], ["db.query", "trusted_internal", ["SELECT COUNT(*) AS n FROM Artist", []], { rows: [{ n: 275 }], truncated: false, totalRows: 1 }]);
  assert.match(calls[1].error ?? "", /read-only|SELECT/);
});

test("bridges: web.search calls are recorded as tainted_web", async () => {
  configureWebSearchForTests({ apiKey: "k", fetch: async () => new Response(JSON.stringify({ results: [{ title: "T", url: "https://e.com/a", excerpts: ["x"] }] }), { status: 200 }), cap: new SearchCap(10) });
  try {
    const state = newChamberState();
    const r = await withTurnBudget(() => runChamber(`const s = await web.search("goal", ["a b c"]); return s.results.length;`, {}, { config: { enableTypeCheck: true, maxCodeRetries: 2 }, ontology: `${BINDING_TYPES}\n${FILES_TYPES}\n${WEB_SEARCH_TYPES}`, state }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(state.calls.map((c) => [c.bridge, c.provenance, c.attempt]), [["web.search", "tainted_web", 1]]);
  } finally { configureWebSearchForTests("reset"); }
});

// ---------- the middleware: only the final answer is held, then replaced ----------

const input = { threadId: "t", runId: "r", messages: [{ id: "u", role: "user", content: "How many artists?" }], tools: [], context: [], state: {}, forwardedProps: {} } as unknown as RunAgentInput;
const ev = (e: Record<string, unknown>) => e as unknown as BaseEvent;
/** A fake agent run: a preamble, one run_code call (recorded in the turn state), then the final answer. */
const agent = (answer: string) => ({
  run: () => new Observable<BaseEvent>((s) => {
    s.next(ev({ type: EventType.RUN_STARTED }));
    s.next(ev({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m1", role: "assistant", delta: "Let me check." }));
    s.next(ev({ type: EventType.TOOL_CALL_START, toolCallId: "c1", toolCallName: "run_code" }));
    const st = currentTurnBudget()!;
    st.chamber = { ...newChamberState(), attempts: [attempt("275")], calls: [call("db.query")] };
    s.next(ev({ type: EventType.TOOL_CALL_END, toolCallId: "c1" }));
    s.next(ev({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m2", role: "assistant", delta: answer.slice(0, 5) }));
    s.next(ev({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m2", delta: answer.slice(5) }));
    s.next(ev({ type: EventType.RUN_FINISHED }));
    s.complete();
  }),
}) as unknown as AbstractAgent;

test("middleware: the preamble streams before the tool call; the final answer is replaced by the corrected one", async () => {
  const saved: unknown[] = [];
  const remembered: unknown[] = [];
  const mw = innerDoorMiddleware("o", {
    config: () => ({ enableInnerDoor: true, maxVerifyRetries: 1 }),
    verify: scripted(mismatch("x"), verified).verify,
    synthesize: async () => "There are 275 artists.",
    save: (t) => saved.push(t),
    remember: async (a) => { remembered.push(a); return true; },
  });
  const events = await withTurnBudget(() => firstValueFrom(mw(input, agent("There are 300 artists.")).pipe(toArray())));
  const types = events.map((e) => e.type);
  assert.deepEqual(types, [EventType.RUN_STARTED, EventType.TEXT_MESSAGE_CHUNK, EventType.TOOL_CALL_START, EventType.TOOL_CALL_END, EventType.TEXT_MESSAGE_CHUNK, EventType.RUN_FINISHED]);
  const texts = events.filter((e) => e.type === EventType.TEXT_MESSAGE_CHUNK) as unknown as { messageId: string; delta: string }[];
  assert.deepEqual(texts.map((t) => [t.messageId, t.delta]), [["m1", "Let me check."], ["m2", "There are 275 artists."]]);
  assert.deepEqual((saved[0] as { badge: string }).badge, BADGES.verifiedInternal);
  assert.deepEqual(remembered, [{ threadId: "t", resourceId: "o", draft: "There are 300 artists.", finalText: "There are 275 artists." }]);
});

test("middleware: Inner Door off (ablation) streams the draft untouched and saves nothing", async () => {
  const saved: unknown[] = [];
  const mw = innerDoorMiddleware("o", { config: () => ({ enableInnerDoor: false, maxVerifyRetries: 1 }), verify: async () => { throw new Error("must not run"); }, save: (t) => saved.push(t) });
  const events = await withTurnBudget(() => firstValueFrom(mw(input, agent("There are 300 artists.")).pipe(toArray())));
  const deltas = events.filter((e) => e.type === EventType.TEXT_MESSAGE_CHUNK).map((e) => (e as unknown as { delta: string }).delta).join("");
  assert.equal(deltas, "Let me check.There are 300 artists.");
  assert.equal(saved.length, 0);
});

test("middleware: a turn that ran no code passes through and clears any old badge", async () => {
  const saved: unknown[] = [];
  const plain = { run: () => new Observable<BaseEvent>((s) => { s.next(ev({ type: EventType.RUN_STARTED })); s.next(ev({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m", delta: "Hi!" })); s.next(ev({ type: EventType.RUN_FINISHED })); s.complete(); }) } as unknown as AbstractAgent;
  const mw = innerDoorMiddleware("o", { config: () => ({ enableInnerDoor: true, maxVerifyRetries: 1 }), verify: async () => { throw new Error("must not run"); }, save: (t) => saved.push(t) });
  const events = await withTurnBudget(() => firstValueFrom(mw(input, plain).pipe(toArray())));
  assert.equal(events.length, 3);
  assert.deepEqual(saved, [null]);
});

// ---------- chat history keeps what the user saw ----------

const stored = (id: string, parts: StoredMessage["content"]["parts"], role = "assistant"): StoredMessage => ({ id, role, content: { format: 2, parts } });
const turnParts = (answer: string) => [
  { type: "step-start" }, { type: "text", text: "Let me check." },
  { type: "tool-invocation", toolInvocation: { toolName: "run_code" } },
  { type: "step-start" }, { type: "text", text: answer.slice(0, 6) }, { type: "text", text: answer.slice(6) },
];

test("history: only the final text run is replaced; the preamble and the tool call stay", () => {
  const m = stored("a1", turnParts("There are 300 artists."));
  const next = rewriteFinalText(m, "There are 300 artists.", "There are 275 artists.")!;
  assert.deepEqual(next.content.parts, [...turnParts("x").slice(0, 4), { type: "text", text: "There are 275 artists." }]);
  assert.equal(rewriteFinalText(m, "Something else.", "x"), null);
  assert.equal(rewriteFinalText(stored("a2", [{ type: "tool-invocation" }]), "", "x"), null);
});

test("history: the shown answer replaces the stored draft, once Mastra has saved it", async () => {
  let recalls = 0;
  const updates: unknown[] = [];
  const mem = {
    recall: async () => {
      recalls++;
      // The first look comes before Mastra has saved this turn's answer.
      const msgs = [stored("u0", [{ type: "text", text: "earlier" }], "user"), stored("a0", [{ type: "step-start" }, { type: "text", text: "There are 300 artists." }]), stored("u1", [{ type: "text", text: "How many artists?" }], "user")];
      return { messages: recalls === 1 ? msgs : [...msgs, stored("a1", turnParts("There are 300 artists."))] };
    },
    updateMessages: async (a: { messages: unknown[] }) => { updates.push(...a.messages); return []; },
  };
  const ok = await saveShownAnswer(mem, { threadId: "t", resourceId: "o", draft: "There are 300 artists.", finalText: "There are 275 artists." }, { delayMs: 1 });
  assert.equal(ok, true);
  assert.equal(recalls, 2);
  assert.equal(updates.length, 1, "an earlier turn with the same text is left alone");
  const u = updates[0] as StoredMessage;
  assert.equal(u.id, "a1");
  assert.equal(u.content.parts.at(-1)?.text, "There are 275 artists.");
});

test("history: gives up quietly when the draft never shows up", async () => {
  const mem = { recall: async () => ({ messages: [] }), updateMessages: async () => { throw new Error("must not update"); } };
  assert.equal(await saveShownAnswer(mem, { threadId: "t", draft: "d", finalText: "f" }, { retries: 2, delayMs: 1 }), false);
});
