// Phase 2: the static type-check gate runs before QuickJS-WASM and keeps invalid ontology usage out of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTypeErrors, ontologyErrors, ontologyHash, typecheck } from "../lib/chamber/typecheck";
import { CHAMBER_CLOSED, newChamberState, runChamber, stdoutOf } from "../lib/chamber/chamber";
import { BINDING_TYPES, WEB_SEARCH_TYPES } from "../lib/bindings";
import { FILES_TYPES } from "../lib/files/binding";
import { runCode, type RunResult } from "../lib/sandbox";

const ONTOLOGY = `${BINDING_TYPES}\n${FILES_TYPES}\n${WEB_SEARCH_TYPES}`;
const check = (code: string) => typecheck(code, ONTOLOGY);

test("typecheck: the ontology itself compiles cleanly", () => {
  assert.deepEqual(ontologyErrors(ONTOLOGY), []);
  assert.deepEqual(ontologyErrors(`declare const x: Nope;`).length, 1);
});

test("typecheck: valid ontology usage passes", () => {
  for (const code of [
    `const r = db.query("SELECT Name FROM Artist LIMIT 3"); return r.rows.map((x) => x.Name);`,
    `const rows = db.query("SELECT Total FROM Invoice").rows; return rows.reduce((s, r) => s + Number(r.Total), 0);`,
    `const [p] = await api.geocode("Paris"); const w = await api.weather(p.latitude, p.longitude); return w.current.conditions;`,
    `ui.chart({ type: "bar", title: "t", data: [{ a: "x", b: 1 }], x: "a", y: "b" }); return files.list().length;`,
    `const s = await web.search("goal", ["a b c"]); console.info(s.results.length); return s.results[0]?.url ?? null;`,
  ]) assert.deepEqual(check(code), { ok: true, errors: [] }, code);
});

test("typecheck: wrong property and argument types are caught with the model's own line numbers", () => {
  const r = check(`const a = 1;\nconst r = db.query(42);\nreturn r.rowz;`);
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3]);
  assert.match(r.errors[0].message, /TS2345: Argument of type 'number' is not assignable to parameter of type 'string'/);
  assert.match(r.errors[1].message, /TS2339: Property 'rowz' does not exist/);
  assert.match(check(`return api.country(7);`).errors[0].message, /not assignable/);
  assert.match(check(`ui.chart({ type: "donut", title: "t", data: [], x: "a" }); return 1;`).errors[0].message, /donut/);
});

test("typecheck: strict mode rejects implicit any and unnarrowed Row values", () => {
  assert.match(check(`function f(a) { return a; } return f(1);`).errors[0].message, /TS7006/);
  assert.match(check(`const r = db.query("SELECT 1 AS n").rows[0]; return r.n * 2;`).errors[0].message, /TS(2362|18047)/);
});

test("typecheck: undeclared fetch(), require, process and timers are caught", () => {
  for (const [code, name] of [
    [`return await fetch("https://example.com");`, "fetch"],
    [`const fs = require("fs"); return 1;`, "require"],
    [`return process.env;`, "process"],
    [`setTimeout(() => {}, 1); return 1;`, "setTimeout"],
  ] as const) {
    const r = check(code);
    assert.equal(r.ok, false, code);
    assert.ok(r.errors.some((e) => e.message.includes(`'${name}'`)), JSON.stringify(r.errors));
  }
});

test("typecheck: errors format as the text fed back to the model", () => {
  assert.equal(formatTypeErrors([{ line: 2, message: "TS1: x" }, { line: 0, message: "TS2: y" }]), "line 2: TS1: x\nTS2: y");
  assert.match(ontologyHash("abc"), /^sha256:[0-9a-f]{64}$/);
});

// ---------- the chamber loop: QuickJS-WASM is never invoked for code that fails the check ----------

const spyExec = () => {
  const calls: string[] = [];
  const exec = async (code: string) => { calls.push(code); return runCode(code); };
  return { calls, exec };
};
const cfg = { enableTypeCheck: true, maxCodeRetries: 2 };

test("chamber: invalid code never reaches QuickJS-WASM; the compiler errors go back to the model", async () => {
  const spy = spyExec();
  const state = newChamberState();
  const r = await runChamber(`return db.query(42).rowz;`, {}, { config: cfg, ontology: ONTOLOGY, exec: spy.exec, state });
  assert.equal(spy.calls.length, 0);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /Type check failed, so the code did not run:\nline 1: TS2345/);
  assert.match(!r.ok ? r.error : "", /2 tries left/);
  assert.equal(state.attempts[0].execution_status, "TYPE_ERROR");
  assert.equal(state.attempts[0].typecheck_passed, false);
});

test("chamber: valid code runs, and its attempt records stdout", async () => {
  const spy = spyExec();
  const state = newChamberState();
  const r = await runChamber(`console.log("hi"); return db.query("SELECT COUNT(*) AS n FROM Artist").rows[0].n;`, {}, { config: cfg, ontology: ONTOLOGY, exec: spy.exec, state });
  assert.equal(spy.calls.length, 1);
  assert.equal(r.ok && r.result, 275);
  assert.deepEqual(state.attempts.map((a) => [a.typecheck_passed, a.execution_status, a.stdout]), [[true, "OK", "hi\n275"]]);
  assert.equal(stdoutOf({ ok: false, error: "x", logs: [], durationMs: 0 } as RunResult), "");
});

test("chamber: after maxCodeRetries failed checks in a row it closes for the turn; a pass resets the count", async () => {
  const spy = spyExec();
  const state = newChamberState();
  const deps = { config: cfg, ontology: ONTOLOGY, exec: spy.exec, state };
  await runChamber(`return nope;`, {}, deps);
  await runChamber(`return 1;`, {}, deps); // passes, resets
  await runChamber(`return nope;`, {}, deps);
  await runChamber(`return nope;`, {}, deps);
  const third = await runChamber(`return nope;`, {}, deps);
  assert.equal(state.closed, true);
  assert.match(!third.ok ? third.error : "", /too many times/);
  const after = await runChamber(`return 2;`, {}, deps);
  assert.equal(!after.ok && after.error, CHAMBER_CLOSED);
  assert.deepEqual(spy.calls, ["return 1;"]);
});

test("chamber: with enableTypeCheck off (ablation) code goes straight to QuickJS-WASM", async () => {
  const spy = spyExec();
  const r = await runChamber(`return (1 as any).nope ?? "ran";`, {}, { config: { enableTypeCheck: false, maxCodeRetries: 2 }, ontology: ONTOLOGY, exec: spy.exec, state: newChamberState() });
  assert.equal(spy.calls.length, 1);
  assert.equal(r.ok && r.result, "ran");
  const bad = await runChamber(`return undeclaredThing;`, {}, { config: { enableTypeCheck: false, maxCodeRetries: 2 }, ontology: ONTOLOGY, exec: spy.exec, state: newChamberState() });
  assert.equal(spy.calls.length, 2);
  assert.match(!bad.ok ? bad.error : "", /ReferenceError|not defined/);
});
