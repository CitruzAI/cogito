import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, type ClassifierConfig } from "../lib/guardrails/classifier";
import { logDecisionsFailure, redactForLog, type DecisionsFailure } from "../lib/decisions";
import { SpendCap } from "../lib/validation/cap";
import { validateAnswer } from "../lib/validation/validator";

const cfg: ClassifierConfig = { apiKey: "sk-or-v1-secretsecretsecret", model: "baseten/bison-1", url: "https://openrouter.ai/api/alpha/decisions?x=1", enabled: true, minConfidence: 0.6 };

test("redactForLog blanks keys and bearer tokens, collapses whitespace, truncates", () => {
  assert.equal(redactForLog("bad\n  key sk-or-v1-abcdefghijk and Bearer abc.def"), "bad key [redacted-key] and Bearer [redacted]");
  const long = redactForLog("x".repeat(600));
  assert.ok(long.startsWith("x".repeat(500)));
  assert.match(long, /…\(100 more chars\)$/);
});

test("scope check HTTP failure logs status, model, endpoint and the error body; result unchanged", async () => {
  const lines: DecisionsFailure[] = [];
  const body = JSON.stringify({ error: { code: 400, message: "Invalid model baseten/bison-1 for key sk-or-v1-leakedleaked" } });
  const r = await classify("hello", undefined, cfg, { fetch: async () => new Response(body, { status: 400 }), log: (f) => lines.push(f) });
  assert.deepEqual({ ok: r.ok, error: (r as { error: string }).error }, { ok: false, error: "http" });
  assert.equal(lines.length, 1);
  const out: string[] = [];
  logDecisionsFailure(lines[0], (l) => out.push(l));
  assert.match(out[0], /^\[decisions\] scope check failed: http status=400 model=baseten\/bison-1 endpoint=https:\/\/openrouter\.ai\/api\/alpha\/decisions \d+ms error=/);
  assert.match(out[0], /Invalid model/);
  assert.doesNotMatch(out[0], /leakedleaked|secretsecret|x=1/);
});

test("scope check network error and unreadable body are logged too", async () => {
  const lines: DecisionsFailure[] = [];
  await classify("hello", undefined, cfg, { fetch: async () => { throw new TypeError("fetch failed"); }, log: (f) => lines.push(f) });
  await classify("hello", undefined, cfg, { fetch: async () => new Response("<html>gateway</html>", { status: 200 }), log: (f) => lines.push(f) });
  assert.deepEqual(lines.map((l) => [l.reason, l.detail]), [["network", "TypeError: fetch failed"], ["bad_response", "<html>gateway</html>"]]);
});

test("answer check HTTP failure logs the same fields; result unchanged", async () => {
  const lines: DecisionsFailure[] = [];
  const v = await validateAnswer(
    { question: "q", answer: "Total sales were 2,328.60.", outputs: [JSON.stringify({ ok: true, result: { total: 2328.6 } })] },
    { enabled: true, apiKey: "k", model: "baseten/bison-1", url: "https://openrouter.ai/api/alpha/decisions", mode: "auto", dailyUsd: 1, pricePerToken: 1e-7 } as never,
    { fetch: async () => new Response("upstream overloaded", { status: 503 }), cap: new SpendCap(1), log: (f) => lines.push(f) },
  );
  assert.equal(v.status, "not_checked");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].check, "answer check");
  assert.equal(lines[0].status, 503);
  assert.equal(lines[0].detail, "upstream overloaded");
});

test("decision model fallback: 429 or 5xx retries once on Bison-1 within the same budget; other errors don't", async () => {
  const sent: string[] = [];
  const answer = (model: string) => JSON.stringify({ model, answers: { scope: { type: "choice", choice: "allow", confidence: 0.97 } }, usage: { cost: 0.000004 } });
  const lines: DecisionsFailure[] = [];
  const fb = { ...cfg, model: "microsoft/microsoft-decision-1.1", fallbackModel: "baseten/bison-1", url: "https://openrouter.ai/api/alpha/decisions" };
  const r = await classify("hello", undefined, fb, {
    fetch: async (_u, init) => {
      const m = JSON.parse(String(init!.body)).model as string;
      sent.push(m);
      return m === fb.model ? new Response('{"error":{"message":"Rate limit exceeded","code":429}}', { status: 429 }) : new Response(answer(m), { status: 200 });
    },
    log: (f) => lines.push(f),
  });
  assert.deepEqual(sent, ["microsoft/microsoft-decision-1.1", "baseten/bison-1"]);
  assert.equal(r.ok, true);
  assert.equal((r as { model?: string }).model, "baseten/bison-1");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].status, 429);
  assert.equal(lines[0].fallingBackTo, "baseten/bison-1");
  const out: string[] = [];
  logDecisionsFailure(lines[0], (l) => out.push(l));
  assert.match(out[0], /status=429 model=microsoft\/microsoft-decision-1\.1 .*-> retrying on baseten\/bison-1$/);

  // A 400 is not retried (the fallback would reject it too); neither is a missing fallback.
  sent.length = 0;
  const bad = await classify("hello", undefined, fb, { fetch: async (_u, init) => { sent.push(JSON.parse(String(init!.body)).model); return new Response("bad", { status: 400 }); }, log: () => {} });
  assert.equal(bad.ok, false);
  assert.deepEqual(sent, ["microsoft/microsoft-decision-1.1"]);
  sent.length = 0;
  await classify("hello", undefined, { ...fb, fallbackModel: null }, { fetch: async (_u, init) => { sent.push(JSON.parse(String(init!.body)).model); return new Response("x", { status: 503 }); }, log: () => {} });
  assert.deepEqual(sent, ["microsoft/microsoft-decision-1.1"]);
});
