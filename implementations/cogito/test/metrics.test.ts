import { test } from "node:test";
import assert from "node:assert/strict";
import { Observable } from "rxjs";
import { EventType } from "@ag-ui/core";
import { metered, recordScopeVerdict, totals, turnIndex, turnMetricsMiddleware, withCollector, type CallCost, type TurnMetrics } from "../lib/metrics/turn";
import { describeMetrics, finalAnswerTurn, formatDuration, formatUsd } from "../lib/metrics/display";
import { appendDictation } from "../app/components/voice/dictation";

function fakeModel(cost: number | undefined) {
  return {
    modelId: "z-ai/glm-5.3",
    provider: "openrouter",
    async doStream(_opts?: unknown) {
      const parts = [
        { type: "response-metadata", modelId: "deepseek/deepseek-v4.1-flash" },
        { type: "text-delta", delta: "hi" },
        { type: "finish", usage: { inputTokens: { total: 100 }, outputTokens: { total: 20 } }, providerMetadata: { openrouter: { usage: cost === undefined ? {} : { cost } } } },
      ];
      return { stream: new ReadableStream({ start(c) { parts.forEach((p) => c.enqueue(p)); c.close(); } }) };
    },
    async doGenerate() {
      return { usage: { inputTokens: 5, outputTokens: 1 }, providerMetadata: { openrouter: { usage: { cost: 0.0002 } } } };
    },
  };
}

async function drain(s: ReadableStream) {
  const r = s.getReader();
  while (!(await r.read()).done) { /* consume */ }
}

test("metered model records each call's OpenRouter cost and the model that actually answered", async () => {
  const c = { calls: [] as CallCost[] };
  const model = metered(fakeModel(0.0031));
  assert.equal(model.provider, "openrouter", "other properties pass through");
  await withCollector(c, async () => {
    await drain((await model.doStream({})).stream);
    await model.doGenerate();
    await drain((await metered(fakeModel(undefined)).doStream({})).stream);
  });
  assert.deepEqual(c.calls, [
    { label: "Main LLM", model: "deepseek/deepseek-v4.1-flash", costUsd: 0.0031, inputTokens: 100, outputTokens: 20 },
    { label: "Main LLM", model: "z-ai/glm-5.3", costUsd: 0.0002, inputTokens: 5, outputTokens: 1 },
    { label: "Main LLM", model: "deepseek/deepseek-v4.1-flash", costUsd: null, inputTokens: 100, outputTokens: 20 },
  ]);
  assert.deepEqual(totals(c.calls), { costUsd: 0.0033, complete: false });
});

test("scope check cost is recorded only when the classifier ran", () => {
  const c = { calls: [] as CallCost[] };
  withCollector(c, () => {
    recordScopeVerdict({ source: "rule" }, "m");
    recordScopeVerdict({ source: "empty" }, "m");
    recordScopeVerdict({ source: "classifier", costUsd: 0.00001 }, "m");
    recordScopeVerdict({ source: "classifier" }, "m");
  });
  assert.deepEqual(c.calls.map((x) => x.costUsd), [0.00001, null]);
});

test("turn metrics middleware times the run, saves before RUN_FINISHED, keyed by turn", async () => {
  const saved: { owner: string; threadId: string; m: TurnMetrics }[] = [];
  const order: string[] = [];
  let t = 1000;
  const mw = turnMetricsMiddleware("session-a", () => ({ save: (owner, threadId, _run, m) => { order.push("save"); saved.push({ owner, threadId, m }); } }), () => t);
  const next = {
    run: () => new Observable((sub) => {
      sub.next({ type: EventType.RUN_STARTED });
      // A model call made while the run is going, from inside the agent.
      void (async () => {
        await drain((await metered(fakeModel(0.002)).doStream({})).stream);
        t = 13_400;
        sub.next({ type: EventType.RUN_FINISHED });
        sub.complete();
      })();
    }),
  } as any;
  const input = { threadId: "t1", runId: "r1", messages: [{ role: "user" }, { role: "assistant" }, { role: "user" }] } as any;
  await new Promise<void>((resolve, reject) => mw(input, next).subscribe({ next: (e) => order.push(e.type), error: reject, complete: resolve }));
  assert.deepEqual(order, [EventType.RUN_STARTED, "save", EventType.RUN_FINISHED]);
  assert.equal(saved.length, 1, "saved once");
  assert.equal(saved[0].m.turn, 2);
  assert.equal(saved[0].m.durationMs, 12_400);
  assert.equal(saved[0].m.costUsd, 0.002);
  assert.equal(saved[0].m.complete, true);
  assert.equal(turnIndex({ messages: [] } as any), 0);
});

test("display: label, '~' when a cost is missing, per-model tooltip, final answer of each turn", () => {
  const m: TurnMetrics = { turn: 1, durationMs: 12_400, costUsd: 0.0031, complete: true, calls: [
    { label: "Scope check", model: "deepseek/deepseek-v4.1-flash", costUsd: 0.0001 },
    { label: "Main LLM", model: "z-ai/glm-5.3", costUsd: 0.0015 },
    { label: "Main LLM", model: "z-ai/glm-5.3", costUsd: 0.0015 },
  ] };
  const d = describeMetrics(m);
  assert.equal(d.label, "12.4s · $0.0031");
  assert.match(d.title, /Main LLM · z-ai\/glm-5\.3 × 2: \$0\.0030/);
  assert.match(d.title, /Costs as reported by OpenRouter/);
  const withCheck = describeMetrics(m, [{ label: "Answer check", model: "bison-1", costUsd: null }]);
  assert.equal(withCheck.label, "12.4s · ~$0.0031");
  assert.match(withCheck.title, /Answer check · bison-1: cost not reported/);

  assert.equal(formatUsd(0), "$0");
  assert.equal(formatUsd(0.00004), "<$0.0001");
  assert.equal(formatUsd(0.0123), "$0.012");
  assert.equal(formatDuration(50), "0.1s");
  assert.equal(formatDuration(75_000), "1m 15s");

  const msgs = [
    { id: "u1", role: "user", content: "q1" },
    { id: "a1", role: "assistant", content: "" },
    { id: "a2", role: "assistant", content: "answer one" },
    { id: "u2", role: "user", content: "q2" },
    { id: "a3", role: "assistant", content: "draft" },
    { id: "a4", role: "assistant", content: [{ type: "text", text: "final" }] },
  ];
  assert.equal(finalAnswerTurn("a2", msgs), 1);
  assert.equal(finalAnswerTurn("a1", msgs), null, "no text");
  assert.equal(finalAnswerTurn("a3", msgs), null, "not the last answer of its turn");
  assert.equal(finalAnswerTurn("a4", msgs), 2);
});

test("dictation is appended to what's typed", () => {
  assert.equal(appendDictation("", " hello "), "hello");
  assert.equal(appendDictation("Top artists", "by sales"), "Top artists by sales");
  assert.equal(appendDictation("Top artists ", "by sales"), "Top artists by sales");
  assert.equal(appendDictation("keep", "  "), "keep");
});
