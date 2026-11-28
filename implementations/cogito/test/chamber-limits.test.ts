// Sealed Chamber resource ceilings (SPEC 3.2): CPU time, memory and stack are bounded, every run gets a fresh
// QuickJS-WASM runtime, and the host keeps working after a guest blows a limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCode } from "../lib/sandbox";

const healthy = async () => {
  const r = await runCode(`return 1 + 1;`);
  assert.equal(r.ok && r.result, 2, "host must still run code after a guest hit a limit");
};

test("chamber: while(true){} is interrupted by the CPU budget, well inside the wall-clock timeout", async () => {
  const t0 = Date.now();
  const r = await runCode(`while (true) {}`);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /interrupted.*CPU budget/);
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  await healthy();
});

test("chamber: an allocation bomb hits the memory limit with a clean error", async () => {
  const r = await runCode(`const a: string[] = []; for (;;) a.push("x".repeat(1e6) + a.length);`);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /memory/i);
  await healthy();
});

test("chamber: deep recursion hits the stack limit with a clean error", async () => {
  const r = await runCode(`function f(n: number): number { return f(n + 1) + 1; } return f(0);`);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : "", /stack/i);
  await healthy();
});

test("chamber: each run gets a fresh runtime, nothing carries over", async () => {
  await runCode(`(globalThis as any).leak = 42; return null;`);
  const r = await runCode(`return typeof (globalThis as any).leak;`);
  assert.equal(r.ok && r.result, "undefined");
});
