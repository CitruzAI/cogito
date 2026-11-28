import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryCounters } from "../lib/durable";
import { ALERT_AFTER, FAIL_OPEN_COUNTER, ScopeCheckHealth } from "../lib/guardrails/health";
import type { Verdict } from "../lib/guardrails/precheck";
import { recordScopeVerdict, withCollector, type CallCost, type TurnMetrics } from "../lib/metrics/turn";
import { describeMetrics } from "../lib/metrics/display";

const failOpen = (reason = "timeout"): Verdict => ({ verdict: "allow", source: "fail_open", reason, ms: 4000 });
const ok: Verdict = { verdict: "allow", source: "classifier", costUsd: 0.00001, ms: 300 };

test("scope check health: counts fail-opens per day, warns, alerts on a streak, resets on success", () => {
  const counters = memoryCounters();
  const lines: string[] = [];
  const now = new Date("2026-11-28T10:00:00Z");
  const h = new ScopeCheckHealth(() => counters, () => now, (l) => lines.push(l));

  assert.equal(h.snapshot(true).status, "ok");
  assert.equal(h.observe(ok), false);
  assert.equal(h.observe({ verdict: "deny", category: "finance", source: "rule", ms: 0 }), false);
  assert.equal(h.observe(failOpen("disabled")), false, "switched off on purpose is not a failure");
  assert.equal(lines.length, 0);

  assert.equal(h.observe(failOpen()), true);
  assert.match(lines[0], /WARN scope check failed \(timeout\)/);
  assert.doesNotMatch(lines.join("\n"), /ALERT/);
  assert.equal(h.snapshot(true).status, "degraded");

  for (let i = 1; i < ALERT_AFTER; i++) h.observe(failOpen("http"));
  assert.match(lines.at(-1)!, new RegExp(`ALERT scope check has failed ${ALERT_AFTER} times in a row \\(last: http\\)`));
  const down = h.snapshot(true);
  assert.equal(down.status, "down");
  assert.equal(down.failOpenToday, ALERT_AFTER);
  assert.equal(down.lastReason, "http");
  assert.equal(down.lastFailOpenAt, now.toISOString());
  assert.equal(counters.get(FAIL_OPEN_COUNTER, "2026-11-28"), ALERT_AFTER);

  h.observe(ok);
  const after = h.snapshot(true);
  assert.equal(after.consecutiveFailOpens, 0);
  assert.equal(after.status, "degraded", "still had fail-opens today");
  assert.equal(h.snapshot(false).status, "disabled");
});

test("a fail-open is marked on the answer's metrics as 'Scope check skipped'", () => {
  const c = { calls: [] as CallCost[] };
  withCollector(c, () => {
    recordScopeVerdict(failOpen("disabled"), "bison-1");
    recordScopeVerdict(failOpen("timeout"), "bison-1");
  });
  assert.deepEqual(c.calls, [{ label: "Scope check", model: "bison-1", costUsd: 0, skipped: "timeout" }]);

  const m: TurnMetrics = { turn: 1, durationMs: 9_000, costUsd: 0.001, complete: true, calls: [...c.calls, { label: "Main LLM", model: "x", costUsd: 0.001 }] };
  const d = describeMetrics(m);
  assert.equal(d.label, "9.0s · $0.0010", "a skipped check doesn't turn the total into a lower bound");
  assert.equal(d.warning?.label, "Scope check skipped");
  assert.match(d.warning!.title, /timed out/);
  assert.match(d.title, /Scope check · bison-1: \$0 \(didn't complete: timeout, not counted\)/);
  assert.equal(describeMetrics({ ...m, calls: [{ label: "Main LLM", model: "x", costUsd: 0.001 }] }).warning, undefined);
});
