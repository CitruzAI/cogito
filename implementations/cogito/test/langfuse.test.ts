import { test } from "node:test";
import assert from "node:assert/strict";
import { firstValueFrom, Observable, toArray } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { cleanForTrace, createLangfuse, langfuseConfigFromEnv, probeLangfuse, startGeneration, step, type Langfuse, type Score } from "../lib/tracing/langfuse";
import { langfuseMiddleware } from "../lib/tracing/middleware";
import { currentTurnBudget, withTurnBudget } from "../lib/turn-budget";
import { metered } from "../lib/metrics/turn";
import { postDecisions } from "../lib/decisions";
import { scopeGuard } from "../lib/guardrails/middleware";
import { innerDoorMiddleware } from "../lib/airlock/middleware";
import { newChamberState } from "../lib/chamber/chamber";
import { BADGES } from "../lib/airlock/badges";

const cfg = { publicKey: "pk-lf-test", secretKey: "sk-lf-test", baseUrl: "http://127.0.0.1:9" };
const ev = (e: Record<string, unknown>) => e as unknown as BaseEvent;
const inputOf = (text: string, threadId = "thread-1") =>
  ({ threadId, runId: "run-1", messages: [{ id: "u", role: "user", content: text }], tools: [], context: [], state: {}, forwardedProps: {} }) as unknown as RunAgentInput;

function setup() {
  const exporter = new InMemorySpanExporter();
  const scores: Score[] = [];
  const lf = createLangfuse(cfg, { exporter, score: (_o, s) => { scores.push(s); }, flushScores: async () => {} });
  const spans = async () => { await lf.flush(); return exporter.getFinishedSpans(); };
  return { lf, scores, spans };
}

/** An agent whose run is an async function that emits events. */
const agentOf = (run: (emit: (e: BaseEvent) => void) => Promise<void>) => ({
  run: () => new Observable<BaseEvent>((s) => {
    s.next(ev({ type: EventType.RUN_STARTED }));
    run((e) => s.next(e)).then(() => { s.next(ev({ type: EventType.RUN_FINISHED })); s.complete(); }, (e) => s.error(e));
  }),
}) as unknown as AbstractAgent;
const say = (delta: string, messageId = "m") => ev({ type: EventType.TEXT_MESSAGE_CHUNK, messageId, role: "assistant", delta });
const runTurn = (lf: Langfuse | null, input: RunAgentInput, agent: AbstractAgent, owner = "session-a") =>
  withTurnBudget(() => firstValueFrom(langfuseMiddleware(owner, () => lf)(input, agent).pipe(toArray())));

const attr = (s: ReadableSpan, k: string) => s.attributes[k];
const inputAttr = (s: ReadableSpan) => String(attr(s, "langfuse.observation.input"));
const outputAttr = (s: ReadableSpan) => String(attr(s, "langfuse.observation.output"));
const named = (spans: ReadableSpan[], name: string) => {
  const found = spans.find((s) => s.name === name);
  assert.ok(found, `no "${name}" in ${spans.map((s) => s.name).join(", ")}`);
  return found;
};
const isChildOf = (c: ReadableSpan, p: ReadableSpan) => assert.equal(c.parentSpanContext?.spanId, p.spanContext().spanId, `${c.name} under ${p.name}`);

test("config: needs both keys; trims; base URL defaults to Langfuse Cloud", () => {
  const env = (e: Record<string, string>) => langfuseConfigFromEnv(e as unknown as NodeJS.ProcessEnv);
  assert.equal(env({}), null);
  assert.equal(env({ LANGFUSE_PUBLIC_KEY: "pk" }), null);
  assert.equal(env({ LANGFUSE_PUBLIC_KEY: "pk", LANGFUSE_SECRET_KEY: "  " }), null);
  assert.equal(env({ LANGFUSE_PUBLIC_KEY: "pk", LANGFUSE_SECRET_KEY: "sk" })?.baseUrl, "https://cloud.langfuse.com");
  assert.deepEqual(env({ LANGFUSE_PUBLIC_KEY: " pk ", LANGFUSE_SECRET_KEY: "sk\n", LANGFUSE_BASE_URL: "https://lf.example/", RAILWAY_ENVIRONMENT_NAME: "Production", RAILWAY_GIT_COMMIT_SHA: "abc" }),
    { publicKey: "pk", secretKey: "sk", baseUrl: "https://lf.example", environment: "production", release: "abc" });
});

test("cleaning: image bytes and keys are replaced, everything else is kept", () => {
  const out = cleanForTrace([
    { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array(1000) } },
    { type: "file", mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUg" },
    { type: "text", text: "see data:image/png;base64,iVBORw0KGgoAAAANSUhEUg== and sk-or-v1-abcdefghijklmnop1234, Authorization: Bearer abcdefghijklmnop" },
    { rows: [{ n: 275, ok: true, none: null }], bytes: new Uint8Array(3) },
  ]);
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /iVBOR|abcdefghijklmnop/);
  assert.match(s, /\[image\/png removed\]/);
  assert.match(s, /\[3 bytes removed\]/);
  assert.deepEqual((out as any)[3].rows, [{ n: 275, ok: true, none: null }]);
  assert.equal(cleanForTrace("risk-adjusted-returns-by-quarter"), "risk-adjusted-returns-by-quarter");
});

test("outside a traced turn the helpers just run the code", async () => {
  assert.equal(await step("x", "tool", {}, async () => 7), 7);
  assert.equal(startGeneration("x", { model: "m", input: "i" }), undefined);
  const events = await runTurn(null, inputOf("hi"), agentOf(async (emit) => emit(say("hello"))));
  assert.equal(events.length, 3);
});

test("a turn becomes one trace: question, shown answer, session, nested steps, badge score", async () => {
  const { lf, scores, spans } = setup();
  await runTurn(lf, inputOf("How many artists?"), agentOf(async (emit) => {
    const turn = currentTurnBudget()!;
    turn.traceId = "airlock-123";
    turn.outerDoor = { decision: "ALLOW", confidence: 0.95, policy_id: "p", latency_ms: 3 };
    await step("run_code", "tool", { code: "return 275" }, async () => {
      startGeneration("inner", { model: "m1", input: "q" })?.end({ output: "a", model: "m2", inputTokens: 100, outputTokens: 20, costUsd: 0.003 });
      return { result: 275 };
    });
    turn.innerDoor = { finalText: "", badge: BADGES.verifiedInternal, attempts: [] };
    emit(say("There are ")); emit(say("275 artists."));
  }));
  const all = await spans();
  const root = named(all, "Turn"), tool = named(all, "run_code"), gen = named(all, "inner");
  isChildOf(tool, root); isChildOf(gen, tool);
  assert.equal(root.parentSpanContext, undefined);
  assert.equal(inputAttr(root), "How many artists?");
  assert.equal(outputAttr(root), "There are 275 artists.");
  assert.match(outputAttr(tool), /275/);
  for (const s of all) {
    assert.equal(attr(s, "session.id"), "thread-1", s.name);
    assert.equal(attr(s, "user.id"), "session-a", s.name);
  }
  assert.match(JSON.stringify(root.attributes), /airlock-123/);
  assert.equal(attr(gen, "langfuse.observation.model.name"), "m2");
  assert.deepEqual(JSON.parse(String(attr(gen, "langfuse.observation.usage_details"))), { input: 100, output: 20 });
  assert.deepEqual(JSON.parse(String(attr(gen, "langfuse.observation.cost_details"))), { total: 0.003 });
  assert.deepEqual(scores, [{ name: "badge", value: BADGES.verifiedInternal, dataType: "CATEGORICAL" }]);
});

test("two turns at once keep their steps apart", async () => {
  const { lf, spans } = setup();
  const agent = (tag: string, ms: number) => agentOf(async () => {
    await new Promise((r) => setTimeout(r, ms));
    await step(`step-${tag}`, "tool", {}, async () => { await new Promise((r) => setTimeout(r, 5)); });
  });
  await Promise.all([runTurn(lf, inputOf("a", "ta"), agent("a", 8)), runTurn(lf, inputOf("b", "tb"), agent("b", 4))]);
  const all = await spans();
  for (const t of ["a", "b"]) {
    const s = named(all, `step-${t}`);
    const root = all.find((x) => x.name === "Turn" && attr(x, "session.id") === `t${t}`)!;
    isChildOf(s, root);
    assert.equal(s.spanContext().traceId, root.spanContext().traceId);
  }
  assert.notEqual(named(all, "step-a").spanContext().traceId, named(all, "step-b").spanContext().traceId);
});

test("a failed turn passes its error on and closes the trace as an error, open steps included", async () => {
  const { lf, spans } = setup();
  await assert.rejects(runTurn(lf, inputOf("q"), agentOf(async () => {
    startGeneration("hanging", { model: "m", input: "q" });
    throw new Error("upstream down");
  })), /upstream down/);
  const all = await spans();
  assert.equal(attr(named(all, "Turn"), "langfuse.observation.level"), "ERROR");
  assert.match(String(attr(named(all, "Turn"), "langfuse.observation.status_message")), /upstream down/);
  named(all, "hanging");
});

test("a cancelled turn closes the trace as cancelled", async () => {
  const { lf, spans } = setup();
  await withTurnBudget(async () => {
    const never = { run: () => new Observable<BaseEvent>((s) => { s.next(ev({ type: EventType.RUN_STARTED })); s.next(say("par")); }) } as unknown as AbstractAgent;
    langfuseMiddleware("o", () => lf)(inputOf("q"), never).subscribe().unsubscribe();
  });
  const root = named(await spans(), "Turn");
  assert.equal(attr(root, "langfuse.observation.status_message"), "cancelled");
  assert.equal(outputAttr(root), "par");
});

test("a broken tracer never reaches the chat", async () => {
  const { lf } = setup();
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.join(" ")); };
  try {
    const bad: Langfuse = { ...lf, score: () => { throw new Error("score boom"); }, flush: async () => { throw new Error("flush boom"); } };
    const events = await runTurn(bad, inputOf("q"), agentOf(async (emit) => {
      currentTurnBudget()!.innerDoor = { finalText: "", badge: BADGES.unverified, attempts: [] };
      const r = await step("t", "tool", {}, async () => 5, () => { throw new Error("output boom"); });
      emit(say(`got ${r}`));
    }));
    assert.deepEqual(events.map((e) => e.type), [EventType.RUN_STARTED, EventType.TEXT_MESSAGE_CHUNK, EventType.RUN_FINISHED]);
    const down = await runTurn({ ...lf, start: () => { throw new Error("start boom"); } }, inputOf("q"), agentOf(async (emit) => emit(say("ok"))));
    assert.equal(down.length, 3);
    await new Promise((r) => setTimeout(r, 5));
  } finally { console.error = real; }
  assert.ok(errors.some((e) => /flush boom/.test(e)));
  assert.ok(errors.every((e) => e.startsWith("[langfuse]")));
});

test("main LLM: a streamed call carries prompt, text, tool calls, tokens and cost; images stay out", async () => {
  const { lf, spans } = setup();
  const model = metered({
    modelId: "primary",
    async doStream(_o: unknown) {
      const parts = [
        { type: "response-metadata", modelId: "fallback" },
        { type: "reasoning-delta", id: "r", delta: "hmm" },
        { type: "text-delta", id: "t", delta: "Let " }, { type: "text-delta", id: "t", delta: "me check" },
        { type: "tool-call", toolCallId: "c", toolName: "run_code", input: "{\"code\":\"1\"}" },
        { type: "finish", usage: { inputTokens: { total: 100 }, outputTokens: { total: 20 } }, providerMetadata: { openrouter: { usage: { cost: 0.004 } } } },
      ];
      return { stream: new ReadableStream({ start(c) { parts.forEach((p) => c.enqueue(p)); c.close(); } }) };
    },
  });
  await runTurn(lf, inputOf("q"), agentOf(async () => {
    const { stream } = await model.doStream({ prompt: [{ role: "user", content: [{ type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }, { type: "text", text: "what is this" }] }] });
    const r = stream.getReader();
    while (!(await r.read()).done) { /* drain */ }
  }));
  const gen = named(await spans(), "Main LLM");
  assert.match(inputAttr(gen), /what is this/);
  assert.match(inputAttr(gen), /\[image\/png removed\]/);
  assert.deepEqual(JSON.parse(outputAttr(gen)), { text: "Let me check", reasoning: "hmm", toolCalls: [{ name: "run_code", input: "{\"code\":\"1\"}" }] });
  assert.equal(attr(gen, "langfuse.observation.model.name"), "fallback");
  assert.deepEqual(JSON.parse(String(attr(gen, "langfuse.observation.cost_details"))), { total: 0.004 });
  assert.ok(attr(gen, "langfuse.observation.completion_start_time"));
});

test("main LLM: non-streamed output, and a call that throws is an error step and still throws", async () => {
  const { lf, spans } = setup();
  const ok = metered({ modelId: "m", async doGenerate(_o: unknown) { return { content: [{ type: "text", text: "fixed" }], usage: { inputTokens: 5, outputTokens: 1 } }; } }, "good");
  const bad = metered({ modelId: "m", async doStream(_o: unknown): Promise<{ stream: ReadableStream }> { throw new Error("402 no credit"); } }, "bad");
  await runTurn(lf, inputOf("q"), agentOf(async () => {
    await ok.doGenerate({ prompt: [] });
    await assert.rejects(bad.doStream({ prompt: [] }), /402/);
  }));
  const all = await spans();
  assert.equal(outputAttr(named(all, "good")), "fixed");
  assert.equal(attr(named(all, "good"), "langfuse.observation.cost_details"), undefined, "no reported cost: left to Langfuse");
  assert.equal(attr(named(all, "bad"), "langfuse.observation.level"), "ERROR");
});

test("decisions calls: one step per model tried, with cost, and never the key", async () => {
  const { lf, spans } = setup();
  let n = 0;
  const fetch = (async () => n++ === 0 ? new Response("slow down", { status: 429 }) : new Response(JSON.stringify({ answers: { scope: { type: "choice", choice: "allow" } }, usage: { cost: 0.00002, input_tokens: 400 } }))) as typeof globalThis.fetch;
  await runTurn(lf, inputOf("q"), agentOf(async () => {
    await postDecisions({ check: "scope check", url: "http://127.0.0.1/d", apiKey: "sk-or-v1-secretsecretsecret", body: { state: { user_message: "hi" } }, model: "a", fallbackModel: "b", timeoutMs: 2000, fetch, log: () => {} });
  }));
  const all = await spans();
  const calls = all.filter((s) => s.name === "scope check");
  assert.deepEqual(calls.map((s) => [attr(s, "langfuse.observation.model.name"), attr(s, "langfuse.observation.level")]), [["a", "ERROR"], ["b", undefined]]);
  assert.match(outputAttr(calls[1]), /allow/);
  assert.deepEqual(JSON.parse(String(attr(calls[1], "langfuse.observation.cost_details"))), { total: 0.00002 });
  assert.doesNotMatch(JSON.stringify(all.map((s) => s.attributes)), /secretsecret/);
});

test("a refused message: the Outer Door step, the refusal as output, a Rejected badge, no model step", async () => {
  const { lf, scores, spans } = setup();
  const guard = scopeGuard(async () => ({ verdict: "deny", category: "finance", source: "rule", ms: 1, confidence: 1 }), () => {}, () => ({ enableOuterDoor: true }));
  const guarded = { run: (i: RunAgentInput) => guard(i, { run: () => { throw new Error("must not run"); } } as unknown as AbstractAgent) } as unknown as AbstractAgent;
  await runTurn(lf, inputOf("should I buy Tesla?"), guarded);
  const all = await spans();
  assert.deepEqual(all.map((s) => s.name).sort(), ["Outer Door", "Turn"]);
  assert.match(outputAttr(named(all, "Outer Door")), /finance/);
  assert.ok(outputAttr(named(all, "Turn")).length > 20);
  assert.equal(scores[0].value, BADGES.rejectedScope);
});

test("the Inner Door step shows the mismatch and the correction, and the turn shows the corrected answer", async () => {
  const { lf, spans } = setup();
  let n = 0;
  const door = innerDoorMiddleware("o", {
    config: () => ({ enableInnerDoor: true, maxVerifyRetries: 1 }),
    verify: async () => n++ === 0 ? { verdict: "MISMATCH", confidence: 0.9, mismatches: ["300 is wrong"] } : { verdict: "VERIFIED", confidence: 0.97, mismatches: [] },
    synthesize: async () => "There are 275 artists.", save: () => {}, remember: async () => true,
  });
  const inner = agentOf(async (emit) => {
    currentTurnBudget()!.chamber = { ...newChamberState(), attempts: [{ attempt: 1, code: "", typecheck_passed: true, typecheck_errors: [], execution_status: "OK", stdout: "275", latency_ms: 1 }] };
    emit(say("There are 300 artists."));
  });
  await runTurn(lf, inputOf("How many artists?"), { run: (i: RunAgentInput) => door(i, inner) } as unknown as AbstractAgent);
  const all = await spans();
  isChildOf(named(all, "Inner Door"), named(all, "Turn"));
  assert.match(outputAttr(named(all, "Inner Door")), /300 is wrong/);
  assert.equal(outputAttr(named(all, "Turn")), "There are 275 artists.");
});

test("startup probe: says whether the keys work, without printing them", async () => {
  let auth = "";
  const ok = await probeLangfuse(cfg, (async (_u: unknown, i: RequestInit) => { auth = new Headers(i.headers).get("authorization") ?? ""; return new Response("{}"); }) as typeof fetch);
  assert.equal(ok, "[langfuse] tracing chat turns to http://127.0.0.1:9: keys ok");
  assert.equal(auth, `Basic ${Buffer.from("pk-lf-test:sk-lf-test").toString("base64")}`);
  const denied = await probeLangfuse(cfg, (async () => new Response("", { status: 401 })) as typeof fetch);
  assert.match(denied, /HTTP 401/);
  const down = await probeLangfuse(cfg, (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch);
  assert.match(down, /ECONNREFUSED/);
  assert.doesNotMatch(ok + denied + down, /sk-lf/);
});
