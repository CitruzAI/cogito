import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractClaims, MAX_CLAIMS } from "../lib/validation/claims";
import { SpendCap } from "../lib/validation/cap";
import { turnFor } from "../lib/validation/turn";
import {
  allowedUrl, buildRequest, configFromEnv, DEFAULT_MODEL, parseResponse, summarize, validateAnswer,
  type ValidatorConfig,
} from "../lib/validation/validator";
import { runCode } from "../lib/sandbox";

const TOP5_ANSWER = `Top 5 artists by total sales:

| Rank | Artist | Sales (USD) |
|---|---|---|
| 1 | Iron Maiden | $138.60 |
| 2 | U2 | $105.93 |

Iron Maiden leads with $138.60 in sales, ahead of U2. The chart above visualizes the comparison. Want me to break it down by year?`;
const TOP5_OUTPUT = JSON.stringify({ ok: true, result: [{ artist: "Iron Maiden", total: 138.6 }, { artist: "U2", total: 105.93 }], logs: [], durationMs: 12 });

// ---------- claim extraction ----------

test("claims: table rows become header-labelled claims; prose keeps checkable sentences only", () => {
  const { claims, dropped } = extractClaims(TOP5_ANSWER, TOP5_OUTPUT);
  assert.deepEqual(claims, [
    "Rank: 1; Artist: Iron Maiden; Sales (USD): $138.60",
    "Rank: 2; Artist: U2; Sales (USD): $105.93",
    "Iron Maiden leads with $138.60 in sales, ahead of U2.",
  ]);
  assert.equal(dropped, 0);
});

test("claims: decimals are not split, questions and filler are dropped, code blocks ignored", () => {
  const { claims } = extractClaims("Revenue was $1.5 million in 2013. Is that good?\n```ts\nconst x = 42;\n```\nHere you go.", "");
  assert.deepEqual(claims, ["Revenue was $1.5 million in 2013."]);
});

test("claims: non-numeric sentences count only when they name something in the outputs", () => {
  const ev = JSON.stringify({ result: [{ genre: "Rock" }] });
  assert.deepEqual(extractClaims("The top genre is Rock. The weather is lovely in Paris.", ev).claims, ["The top genre is Rock."]);
});

test("claims: markdown is stripped, list items handled, duplicates removed, capped", () => {
  const md = "- **Brazil** has 5 customers.\n- **Brazil** has 5 customers.\n1. Canada has 8 customers.";
  assert.deepEqual(extractClaims(md).claims, ["Brazil has 5 customers.", "Canada has 8 customers."]);
  const many = Array.from({ length: MAX_CLAIMS + 5 }, (_, i) => `Item ${i} sold ${i + 1} units.`).join(" ");
  const r = extractClaims(many);
  assert.equal(r.claims.length, MAX_CLAIMS);
  assert.equal(r.dropped, 5);
});

// ---------- request builder ----------

test("request: one fixed-answer choice question per claim, outputs in state, model slug", () => {
  const body = buildRequest(DEFAULT_MODEL, { question: "Top 5 artists", outputs: [TOP5_OUTPUT] }, ["a claim", "b claim"]);
  assert.equal(body.model, "microsoft/microsoft-decision-1.1");
  assert.deepEqual(Object.keys(body.questions), ["claim_1", "claim_2"]);
  for (const k of Object.keys(body.questions)) assert.match(k, /^[A-Za-z0-9_-]{1,64}$/);
  const q = body.questions.claim_1;
  assert.equal(q.type, "choice");
  assert.deepEqual(Object.keys(q.criteria).sort(), ["contradicted", "not_in_data", "supported"]);
  assert.match(q.instructions, /"a claim"/);
  assert.equal(body.state.user_question, "Top 5 artists");
  assert.deepEqual(body.state.tool_outputs, [{ ok: true, result: JSON.parse(TOP5_OUTPUT).result, error: undefined, logs: [] }]);
});

test("request: huge outputs are truncated to stay inside the model's context", () => {
  const big = JSON.stringify({ ok: true, result: "x".repeat(50_000) });
  const body = buildRequest(DEFAULT_MODEL, { outputs: [big, big, big, big, big] }, ["c"]);
  const size = JSON.stringify(body.state).length;
  assert.ok(size < 45_000, `state is ${size} chars`);
  assert.match(String(body.state.tool_outputs[0]), /\[truncated\]$/);
});

// ---------- response parsing + verdict ----------

const choice = (choice: string, confidence: number) => ({ type: "choice", choice, confidence, probabilities: { [choice]: confidence } });

test("parse: maps answers to claims; low confidence, refusals and missing keys are uncertain", () => {
  const claims = ["a", "b", "c", "d", "e"];
  const r = parseResponse({
    answers: { claim_1: choice("supported", 0.97), claim_2: choice("contradicted", 0.9), claim_3: choice("supported", 0.4), claim_4: { type: "refusal" } },
    usage: { cost: 0.0000213 },
  }, claims);
  assert.ok(r);
  assert.deepEqual(r.checks.map((c) => c.verdict), ["supported", "contradicted", "uncertain", "uncertain", "uncertain"]);
  assert.equal(r.costUsd, 0.0000213);
});

test("parse: malformed body is rejected; unknown choice labels are uncertain", () => {
  assert.equal(parseResponse({ nope: true }, ["a"]), null);
  assert.equal(parseResponse("<html>", ["a"]), null);
  assert.equal(parseResponse({ answers: { claim_1: choice("maybe", 0.99) } }, ["a"])!.checks[0].verdict, "uncertain");
});

test("summarize: verified / partly / unverified / no claims", () => {
  const ok = { claim: "x", verdict: "supported" as const, confidence: 0.9 };
  const bad = { claim: "y", verdict: "contradicted" as const, confidence: 0.8 };
  assert.equal(summarize([ok, ok]).status, "verified");
  assert.equal(summarize([ok, bad]).status, "partly");
  assert.equal(summarize([bad]).status, "unverified");
  const hi = { claim: "z", verdict: "supported" as const, confidence: 0.98 };
  const unsure = { claim: "u", verdict: "not_in_data" as const, confidence: 0.9 };
  assert.equal(summarize([hi, hi, unsure]).status, "verified", "90%+ confidence with nothing contradicted");
  assert.equal(summarize([hi, { ...bad, confidence: 0.99 }]).status, "partly", "a contradicted claim stays partly verified");
  assert.equal(summarize([]).status, "no_claims");
  const s = summarize([ok, bad]);
  assert.equal(s.status !== "no_claims" && s.status !== "not_checked" && s.confidence, 0.85);
});

// ---------- spend cap ----------

test("cap: reserves until the daily limit, settles to actual cost, resets at IST midnight", () => {
  let now = new Date("2026-11-24T18:00:00Z"); // 23:30 IST
  const cap = new SpendCap(0.001, () => now);
  assert.equal(cap.reserve(0.0006), true);
  assert.equal(cap.reserve(0.0006), false, "would exceed");
  cap.settle(0.0006, 0.0001); // actual was cheaper
  assert.ok(Math.abs(cap.spentUsd - 0.0001) < 1e-12);
  assert.equal(cap.reserve(0.0006), true);
  now = new Date("2026-11-24T18:31:00Z"); // 00:01 IST next day
  assert.equal(cap.spentUsd, 0);
  assert.equal(new SpendCap(0).reserve(0.000001), false, "a zero cap blocks everything");
});

// ---------- orchestration + failure modes (mocked fetch, no network) ----------

const cfg = (over: Partial<ValidatorConfig> = {}): ValidatorConfig => ({
  enabled: true, mode: "auto", model: DEFAULT_MODEL, url: "https://openrouter.ai/api/alpha/decisions",
  dailyUsd: 0.5, apiKey: "sk-or-test-key", pricePerToken: 0.1 / 1e6, ...over,
});
const input = { question: "Top 5 artists", answer: TOP5_ANSWER, outputs: [TOP5_OUTPUT] };
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("validate: sends the right request and returns a verdict (mocked)", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fetchMock = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return jsonRes({ model: "baseten/bison-1-20261120", answers: { claim_1: choice("supported", 0.98), claim_2: choice("supported", 0.96), claim_3: choice("supported", 0.93) }, usage: { cost: 0.00003 } });
  }) as unknown as typeof fetch;
  const cap = new SpendCap(0.5);
  const v = await validateAnswer(input, cfg(), { fetch: fetchMock, cap });
  assert.equal(v.status, "verified");
  assert.equal(seen!.url, "https://openrouter.ai/api/alpha/decisions");
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, "Bearer sk-or-test-key");
  const sent = JSON.parse(String(seen!.init.body));
  assert.equal(sent.model, "microsoft/microsoft-decision-1.1");
  assert.equal(Object.keys(sent.questions).length, 3);
  assert.ok(Math.abs(cap.spentUsd - 0.00003) < 1e-12, "settled to the reported cost");
});

test("validate: fails open on HTTP errors, timeouts, network errors and bad bodies", async () => {
  const cases: [string, typeof fetch, string][] = [
    ["5xx", (async () => jsonRes({ error: "upstream" }, 502)) as unknown as typeof fetch, "error"],
    ["network", (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch, "error"],
    ["timeout", ((_u: string, init: RequestInit) => new Promise((_, rej) => {
      const hang = setTimeout(() => rej(new Error("mock never answered")), 5_000); // keeps the event loop alive
      init.signal!.addEventListener("abort", () => { clearTimeout(hang); rej(init.signal!.reason); });
    })) as unknown as typeof fetch, "timeout"],
    ["bad body", (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch, "error"],
    ["wrong shape", (async () => jsonRes({ hello: 1 })) as unknown as typeof fetch, "bad_response"],
  ];
  for (const [name, f, reason] of cases) {
    const { durationMs, ...v } = await validateAnswer(input, cfg(), { fetch: f, cap: new SpendCap(0.5), timeoutMs: 50 });
    assert.deepEqual(v, { status: "not_checked", reason }, name);
    assert.equal(typeof durationMs, "number", `${name}: a failed call still reports how long it took`);
  }
});

test("validate: durationMs is the wall time of the decisions call, only when a call was made", async () => {
  let t = 1_000;
  const now = () => t;
  const ok = (async () => { t += 835.4; return jsonRes({ answers: { claim_1: choice("supported", 0.98), claim_2: choice("supported", 0.96), claim_3: choice("supported", 0.93) } }); }) as unknown as typeof fetch;
  const v = await validateAnswer(input, cfg(), { fetch: ok, cap: new SpendCap(0.5), now });
  assert.equal(v.status, "verified");
  assert.equal(v.durationMs, 835, "rounded to whole ms");
  assert.equal(v.cached, undefined, "only the route's cache sets cached");
  const slow = (async () => { t += 4_000; return jsonRes({ error: "upstream" }, 502); }) as unknown as typeof fetch;
  assert.deepEqual(await validateAnswer(input, cfg(), { fetch: slow, cap: new SpendCap(0.5), now }), { status: "not_checked", reason: "error", durationMs: 4_000 });
  // No call, no time: limit and no-claims results carry no durationMs (asserted exactly in the next test).
});

test("validate: disabled, missing key and spent cap make no request", async () => {
  let calls = 0;
  const f = (async () => { calls++; return jsonRes({}); }) as unknown as typeof fetch;
  assert.deepEqual(await validateAnswer(input, cfg({ enabled: false }), { fetch: f, cap: new SpendCap(0.5) }), { status: "not_checked", reason: "disabled" });
  assert.deepEqual(await validateAnswer(input, cfg({ apiKey: undefined }), { fetch: f, cap: new SpendCap(0.5) }), { status: "not_checked", reason: "disabled" });
  assert.deepEqual(await validateAnswer(input, cfg(), { fetch: f, cap: new SpendCap(0) }), { status: "not_checked", reason: "limit" });
  assert.deepEqual(await validateAnswer({ ...input, answer: "Sure, happy to help." }, cfg(), { fetch: f, cap: new SpendCap(0.5) }), { status: "no_claims" });
  assert.equal(calls, 0);
});

test("config: off and manual by default, $0.50/day default cap, key only sent to OpenRouter or localhost", () => {
  const c = configFromEnv({} as NodeJS.ProcessEnv);
  assert.equal(c.enabled, false);
  assert.equal(c.dailyUsd, 0.5);
  assert.equal(c.mode, "manual", "manual by default");
  assert.equal(configFromEnv({ VALIDATION_MODE: "auto" } as unknown as NodeJS.ProcessEnv).mode, "auto");
  assert.equal(configFromEnv({ VALIDATION_MODE: "bogus" } as unknown as NodeJS.ProcessEnv).mode, "manual");
  assert.equal(c.model, "microsoft/microsoft-decision-1.1");
  assert.equal(c.fallbackModel, "baseten/bison-1");
  assert.ok(Math.abs(c.pricePerToken - 0.1 / 1e6) < 1e-15, "reserves at the dearer fallback price");
  assert.equal(configFromEnv({ DECISION_FALLBACK_MODEL: "off" } as unknown as NodeJS.ProcessEnv).fallbackModel, null);
  const noFb = configFromEnv({ DECISION_FALLBACK_MODEL: "off" } as unknown as NodeJS.ProcessEnv);
  assert.ok(Math.abs(noFb.pricePerToken - 0.042 / 1e6) < 1e-15);
  assert.equal(configFromEnv({ VALIDATION_MODEL: "baseten/bison-1" } as unknown as NodeJS.ProcessEnv).fallbackModel, null, "no fallback to itself");
  assert.equal(configFromEnv({ VALIDATION_URL: "https://evil.example/decisions" } as unknown as NodeJS.ProcessEnv).url, "https://openrouter.ai/api/alpha/decisions");
  assert.equal(allowedUrl("http://127.0.0.1:3299/decisions"), true);
  assert.equal(allowedUrl("http://openrouter.ai/api/alpha/decisions"), false);
});

// ---------- turn assembly (client helper) ----------

test("turn: only the final answer of a code-backed turn gets checked, with that turn's run_code outputs", () => {
  const msgs = [
    { id: "u1", role: "user", content: "Top 5 artists" },
    { id: "a1", role: "assistant", content: "", toolCalls: [{ id: "t1", function: { name: "run_code" } }] },
    { id: "r1", role: "tool", toolCallId: "t1", content: TOP5_OUTPUT },
    { id: "a2", role: "assistant", content: TOP5_ANSWER },
    { id: "u2", role: "user", content: "hi" },
    { id: "a3", role: "assistant", content: "Hello!" },
  ];
  assert.deepEqual(turnFor("a2", msgs), { question: "Top 5 artists", answer: TOP5_ANSWER, outputs: [TOP5_OUTPUT] });
  assert.equal(turnFor("a1", msgs), null, "no text");
  assert.equal(turnFor("a3", msgs), null, "no code ran");
});

// ---------- the key never reaches the sandbox ----------

test("security: the API key is not visible to sandboxed code, and the sandbox can't reach the decisions API", async () => {
  const sentinel = "sk-or-v1-SENTINEL-do-not-leak";
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = sentinel;
  try {
    const r = await runCode(`
      const seen = [];
      const walk = (o, depth) => { if (depth > 3 || o == null) return; for (const k of Object.getOwnPropertyNames(o)) { try { const v = o[k]; seen.push(k); if (typeof v === "string") seen.push(v); else if (typeof v === "object" || typeof v === "function") walk(v, depth + 1); } catch {} } };
      walk(globalThis, 0);
      return { dump: seen.join("|"), hasProcess: typeof process, hasRequire: typeof require };`);
    assert.equal(r.ok, true, JSON.stringify(r));
    const out = JSON.stringify(r);
    assert.ok(!out.includes(sentinel), "key leaked into the sandbox");
    assert.ok(!out.includes("validat"), "validator is not exposed as a binding");
    const call = await runCode(`return await api.getJson("https://openrouter.ai/api/alpha/decisions");`);
    assert.equal(call.ok, false);
    assert.match(!call.ok ? call.error : "", /Host not allowed/);
  } finally {
    if (prev === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = prev;
  }
  // Structural guard: the sandbox and its bindings never import the validator.
  for (const f of ["lib/sandbox.ts", "lib/bindings.ts"]) assert.ok(!/validation/.test(readFileSync(f, "utf8")), `${f} imports validation`);
});

test("turn: an answer next to a PDF card is still checkable; PDF refs aren't sent as evidence", () => {
  const pdfOut = JSON.stringify({
    ok: true, result: [{ artist: "Iron Maiden", total: 138.6 }], logs: [], durationMs: 40,
    pdfs: [{ id: "abc", title: "Top artists", pages: 2, bytes: 48_000, url: "/api/pdf/abc", filename: "top-artists.pdf" }],
  });
  const answer = "I've built a 2-page PDF report. Iron Maiden leads with $138.60.";
  const msgs = [
    { id: "u1", role: "user", content: "Make me a PDF of the top artists" },
    { id: "a1", role: "assistant", content: "", toolCalls: [{ id: "t1", function: { name: "run_code" } }] },
    { id: "r1", role: "tool", toolCallId: "t1", content: pdfOut },
    { id: "a2", role: "assistant", content: answer },
  ];
  const turn = turnFor("a2", msgs);
  assert.ok(turn);
  const body = buildRequest(DEFAULT_MODEL, turn, extractClaims(turn.answer, pdfOut).claims);
  assert.equal(Object.keys(body.questions).length, 2);
  assert.ok(!JSON.stringify(body.state).includes("/api/pdf/"), "download URLs are not evidence");
});
