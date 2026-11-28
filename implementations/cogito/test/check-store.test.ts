import { test } from "node:test";
import assert from "node:assert/strict";
import { createCheckStore, turnKey } from "../lib/validation/check-store";
import type { Validation } from "../lib/validation/validator";

const turn = { question: "Latest OpenAI news?", answer: "OpenAI launched X (Reuters).", outputs: ['{"ok":true}'] };
const verified = { status: "verified", claims: [], confidence: 1, skippedClaims: 0 } as unknown as Validation;

function deferred() {
  let resolve!: (v: Validation) => void;
  const p = new Promise<Validation>((r) => (resolve = r));
  return { p, resolve };
}

test("a started check is found for any copy of the same answer, whatever its message id", async () => {
  const d = deferred();
  let calls = 0;
  const s = createCheckStore(() => { calls++; return d.p; });
  assert.equal(s.get(turn, "msg-a"), undefined); // button
  s.start(turn, { byUser: true, id: "msg-a" });
  // While pending, a re-rendered copy under a new id and a fresh-but-equal turn object both read "pending",
  // so the button can't come back before the result lands.
  assert.equal(s.get({ ...turn, outputs: [...turn.outputs] }, "msg-b"), "pending");
  assert.equal(s.get(turn), "pending");
  assert.ok(s.wasRequested(turn, "msg-b"));
  s.start(turn, { id: "msg-b" }); // a second copy's auto-start is a no-op
  assert.equal(calls, 1);
  d.resolve(verified);
  await d.p; await new Promise((r) => setImmediate(r));
  assert.equal(s.get(turn, "msg-b"), verified);
});

test("the same message keeps its state if its content representation shifts", () => {
  const s = createCheckStore(() => new Promise(() => {}));
  s.start(turn, { byUser: true, id: "msg-a" });
  const shifted = { ...turn, outputs: ['{"ok": true}'] };
  assert.equal(s.get(shifted, "msg-a"), "pending");
  assert.ok(s.wasRequested(shifted, "msg-a"));
  assert.equal(s.get(shifted, "other"), undefined); // a genuinely different answer still gets its own button
});

test("subscribers are told about pending and result; a failed check settles as not_checked", async () => {
  const s = createCheckStore(() => Promise.reject(new Error("net")));
  let n = 0; s.subscribe(() => n++);
  s.start(turn, { id: "m" });
  assert.equal(s.get(turn), "pending");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.get(turn), { status: "not_checked", reason: "error" });
  assert.ok(n >= 2);
});

test("turnKey depends on all content and on part boundaries", () => {
  assert.equal(turnKey(turn), turnKey({ ...turn }));
  assert.notEqual(turnKey(turn), turnKey({ ...turn, answer: turn.answer + "!" }));
  assert.notEqual(turnKey({ question: "ab", answer: "c", outputs: ["x"] }), turnKey({ question: "a", answer: "bc", outputs: ["x"] }));
});
