// Regression for the #33 preview crash: in the Next.js server build the type checker's lib path came out as a
// module id, so every check threw; the throw escaped run_code, and the chat crashed rendering a result
// without `logs`. The chamber now never throws, the lib path comes from TypeScript itself, and the client
// normalises any tool result shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newChamberState, runChamber } from "../lib/chamber/chamber";
import { warmTypecheck } from "../lib/chamber/typecheck";
import { normalizeRunResult } from "../lib/run-result";
import { BINDING_TYPES } from "../lib/bindings";
import { FILES_TYPES } from "../lib/files/binding";

test("chamber: a checker that throws fails closed with a normal result, and QuickJS-WASM is not called", async () => {
  let ran = false;
  const r = await runChamber(`return 1;`, {}, {
    config: { enableTypeCheck: true, maxCodeRetries: 2 }, state: newChamberState(),
    typecheck: () => { throw new TypeError('The "path" argument must be of type string. Received type number (946590)'); },
    exec: async () => { ran = true; return { ok: true, result: 1, logs: [], durationMs: 0 }; },
  });
  assert.equal(ran, false);
  assert.equal(r.ok, false);
  assert.deepEqual(r.logs, []);
  assert.match(!r.ok ? r.error : "", /type checker isn't available/);
});

test("typecheck: the warm-up works and finds TypeScript's lib files without require.resolve", () => {
  assert.ok(warmTypecheck(`${BINDING_TYPES}\n${FILES_TYPES}`) >= 0);
});

test("client: any run_code result shape becomes one the chat can render", () => {
  assert.deepEqual(normalizeRunResult(JSON.stringify({ ok: true, result: 2, logs: ["a"], durationMs: 5, sig: "x" })), { ok: true, result: 2, logs: ["a"], durationMs: 5 });
  assert.deepEqual(normalizeRunResult({ error: { message: "boom" } }), { ok: false, error: "boom", logs: [], durationMs: 0 });
  assert.deepEqual(normalizeRunResult("Error: tool failed"), { ok: false, error: "Error: tool failed", logs: [], durationMs: 0 });
  assert.deepEqual(normalizeRunResult({ ok: false, error: "x", logs: "nope", durationMs: 3, sources: [{ title: "t", url: "u" }] }), { ok: false, error: "x", logs: [], durationMs: 3, sources: [{ title: "t", url: "u" }] });
  assert.equal(normalizeRunResult(undefined), undefined);
});
