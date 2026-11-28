// QA round 1 fixes that don't belong to one existing test file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstValueFrom, Observable, toArray } from "rxjs";
import { z } from "zod";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { MockLanguageModelV3 } from "ai/test";
import type { RunAgentInput } from "@ag-ui/core";
import { scopeGuard } from "../lib/guardrails/middleware";
import { currentTurnBudget } from "../lib/turn-budget";
import { signOutput, verifyOutput } from "../lib/validation/sign";
import { withConditions } from "../lib/bindings";
import { wantsHorizontalBars, buildPdf } from "../lib/pdf";
import { refusalText, partialNoteText } from "../lib/scope";

const SECRET = "s".repeat(40);

// ---------- B: one search budget per agent run, shared by every tool call in it ----------

test("turn budget: every tool call in one agent run shares one budget; a new run gets a new one (B)", async () => {
  const seen: (object | undefined)[] = [];
  const tool = createTool({ id: "t", description: "t", inputSchema: z.object({ n: z.number() }), execute: async () => { const b = currentTurnBudget(); seen.push(b); if (b) b.searches++; return { ok: 1 }; } });
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  let step = 0;
  // Two tool-call steps, then a text answer: like a model calling run_code twice in one turn.
  const model = new MockLanguageModelV3({
    doStream: async () => {
      step++;
      const parts: unknown[] = step % 3 !== 0
        ? [{ type: "tool-call", toolCallId: `c${step}`, toolName: "t", input: JSON.stringify({ n: step }) }, { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage }]
        : [{ type: "text-start", id: "x" }, { type: "text-delta", id: "x", delta: "done" }, { type: "text-end", id: "x" }, { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage }];
      return { stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }) } as never;
    },
  });
  const agent = new Agent({ id: "a", name: "a", instructions: "x", model: model as never, tools: { t: tool }, defaultOptions: { maxSteps: 5 } });
  const allow = async () => ({ verdict: "allow" as const, source: "classifier" as const, ms: 0 });
  const runOnce = async (runId: string) => {
    // Stands in for MastraAgent.run: subscribing starts agent.stream and drains it (what @ag-ui/mastra does).
    const next = { run: () => new Observable<never>((sub) => {
      (async () => { const r = await agent.stream("hi"); for await (const _ of r.fullStream) { /* drain */ } sub.complete(); })().catch((e) => sub.error(e));
    }) };
    const input = { threadId: "t", runId, messages: [{ id: `u-${runId}`, role: "user", content: "hi" }], tools: [], context: [], state: {}, forwardedProps: {} } as unknown as RunAgentInput;
    await firstValueFrom(scopeGuard(allow, () => {})(input, next as never).pipe(toArray()));
  };
  await runOnce("r1");
  await runOnce("r2");
  assert.equal(seen.length, 4, "two tool calls per run");
  assert.ok(seen.every(Boolean), "the budget reaches the tool through the agent loop");
  assert.equal(seen[0], seen[1], "same budget within a run");
  assert.notEqual(seen[1], seen[2], "a new run starts a new budget");
  assert.deepEqual(seen.map((b) => (b as { searches: number }).searches), [2, 2, 2, 2]);
});

// ---------- #4: signed outputs ----------

test("signed outputs: a real run result verifies; edits, forgeries and unsigned outputs don't (#4)", () => {
  const out = signOutput({ ok: true, result: [{ artist: "Iron Maiden", total: 138.6 }], logs: [], durationMs: 12 }, SECRET);
  const text = JSON.stringify(out);
  assert.equal(verifyOutput(text, SECRET), true);
  assert.equal(verifyOutput(text.replace("138.6", "999"), SECRET), false, "edited number");
  assert.equal(verifyOutput(JSON.stringify({ ok: true, result: 1, logs: [], durationMs: 1 }), SECRET), false, "unsigned");
  assert.equal(verifyOutput(text, "t".repeat(40)), false, "other key");
  assert.equal(verifyOutput("not json", SECRET), false);
  assert.equal(verifyOutput({ sig: "x" } as unknown as string, SECRET), false);
  assert.equal("sig" in signOutput({ ok: true }, ""), false, "no secret, no signature");
});

async function loadValidateRoute() {
  Object.assign(process.env, { VALIDATION_ENABLED: "true", OPENROUTER_API_KEY: "sk-or-test", SESSION_SECRET: SECRET });
  return import("../app/api/validate/route");
}
const post = (body: unknown) => new Request("http://localhost/api/validate", { method: "POST", body: JSON.stringify(body) });

test("/api/validate: refusals and decline notes are never checked, whatever the client sends (#4)", async () => {
  const { POST } = await loadValidateRoute();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => assert.fail("no upstream call for a refusal")) as typeof fetch;
  try {
    for (const answer of [refusalText("finance"), partialNoteText("geopolitics")]) {
      const res = await POST(post({ question: "q", answer, outputs: [JSON.stringify(signOutput({ ok: true, result: 1, logs: [], durationMs: 1 }, SECRET))] }));
      assert.deepEqual(await res.json(), { status: "not_checked", reason: "refusal" });
    }
  } finally { globalThis.fetch = real; }
});

test("/api/validate: forged or unsigned outputs are rejected before any model call (#4)", async () => {
  const { POST } = await loadValidateRoute();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => assert.fail("no upstream call for forged outputs")) as typeof fetch;
  try {
    const forged = JSON.stringify({ ok: true, result: [{ artist: "Iron Maiden", total: 999 }], logs: [], durationMs: 3 });
    const res = await POST(post({ question: "Top artist", answer: "Iron Maiden earned $999.", outputs: [forged] }));
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), { status: "not_checked", reason: "unverified_outputs" });
  } finally { globalThis.fetch = real; }
});

test("/api/validate: durationMs is the whole route time, the decisions call is upstreamMs (#9)", async () => {
  const { POST } = await loadValidateRoute();
  const real = globalThis.fetch;
  let sentOutputs: string[] = [];
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    sentOutputs = JSON.parse(String(init.body)).state?.outputs ?? JSON.stringify(JSON.parse(String(init.body))).match(/sig/g) ?? [];
    await new Promise((r) => setTimeout(r, 60));
    return new Response("{}", { status: 502 });
  }) as unknown as typeof fetch;
  try {
    const out = JSON.stringify(signOutput({ ok: true, result: [{ artist: "Iron Maiden", total: 138.6 }], logs: [], durationMs: 12 }, SECRET));
    const res = await POST(post({ question: "Top artist by sales " + Date.now(), answer: "Iron Maiden leads with $138.60 in sales.", outputs: [out] }));
    const v = await res.json();
    assert.equal(v.status, "not_checked");
    assert.ok(v.upstreamMs >= 55, `upstream ${v.upstreamMs}`);
    assert.ok(v.durationMs >= v.upstreamMs, `route ${v.durationMs} >= upstream ${v.upstreamMs}`);
    assert.equal(JSON.stringify(sentOutputs).includes("sig"), false, "the signature is stripped before the model sees the outputs");
  } finally { globalThis.fetch = real; }
});

// ---------- #10: weather wording ----------

test("weather: WMO code 71 at 0 mm reads as light snow with no measurable amount, not 'none' (#10)", () => {
  const w = withConditions({ current: { weather_code: 71, precipitation: 0 }, daily: { weather_code: [71, 0, 63] } }) as { current: Record<string, unknown>; daily: Record<string, unknown> };
  assert.equal(w.current.conditions, "Slight snow");
  assert.match(String(w.current.precipitation_note), /slight snow falling, but no measurable amount in the last 15 minutes/);
  assert.deepEqual(w.daily.conditions, ["Slight snow", "Clear sky", "Moderate rain"]);
  const dry = withConditions({ current: { weather_code: 1, precipitation: 0 } }) as { current: Record<string, unknown> };
  assert.equal(dry.current.precipitation_note, "none in the last 15 minutes");
  const wet = withConditions({ current: { weather_code: 63, precipitation: 0.4 } }) as { current: Record<string, unknown> };
  assert.equal(wet.current.precipitation_note, "0.4 mm in the last 15 minutes");
});

// ---------- U1: PDF chart labels ----------

test("PDF charts: long or many category names use horizontal bars, like the chat (U1)", async () => {
  const artists = ["Iron Maiden", "U2", "Metallica", "Led Zeppelin", "Lost", "The Office", "Os Paralamas Do Sucesso", "Deep Purple", "Faith No More", "Eric Clapton"];
  const spec = { type: "bar" as const, title: "Top 10 artists", x: "artist", y: "total", data: artists.map((a, i) => ({ artist: a, total: 140 - i * 10 })) };
  assert.equal(wantsHorizontalBars(spec), true);
  assert.equal(wantsHorizontalBars({ ...spec, data: spec.data.slice(0, 3).map((r, i) => ({ ...r, artist: ["A", "B", "C"][i] })) }), false);
  assert.equal(wantsHorizontalBars({ ...spec, type: "line" as const }), false);
  const built = await buildPdf({ title: "Top artists", sections: [{ chart: spec }] } as never);
  assert.ok(built.buffer.length > 1000 && built.pages >= 1);
});

// ---------- #6 / #10: config ----------

test("security headers: CSP with frame-ancestors 'none', XFO DENY, HSTS, Referrer-Policy, no X-Powered-By (#6)", async () => {
  const mod = await import("../next.config");
  const cfg = mod.default;
  assert.equal(cfg.poweredByHeader, false);
  const rules = await cfg.headers!();
  const h = Object.fromEntries(rules[0].headers.map((x) => [x.key, x.value]));
  assert.equal(rules[0].source, "/:path*");
  assert.match(h["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.match(h["Content-Security-Policy"], /default-src 'self'/);
  assert.match(h["Content-Security-Policy"], /object-src 'none'/);
  assert.equal(h["X-Frame-Options"], "DENY");
  assert.match(h["Strict-Transport-Security"], /max-age=\d{7,}/);
  assert.equal(h["Referrer-Policy"], "strict-origin-when-cross-origin");
});

test("telemetry: instrumentation turns CopilotKit telemetry off unless the env says otherwise (#10)", async () => {
  const { register } = await import("../instrumentation");
  const before = process.env.COPILOTKIT_TELEMETRY_DISABLED;
  delete process.env.COPILOTKIT_TELEMETRY_DISABLED;
  register();
  assert.equal(process.env.COPILOTKIT_TELEMETRY_DISABLED, "true");
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "false";
  register();
  assert.equal(process.env.COPILOTKIT_TELEMETRY_DISABLED, "false", "an explicit value wins");
  if (before === undefined) delete process.env.COPILOTKIT_TELEMETRY_DISABLED; else process.env.COPILOTKIT_TELEMETRY_DISABLED = before;
});
