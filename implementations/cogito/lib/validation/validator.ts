// Answer validation: after the agent answers, ask a decision model whether each factual claim in
// the answer is supported by that turn's run_code outputs. Runs on the server only (the API route),
// never inside the QuickJS sandbox, so the API key never reaches model-written code.
// Fails open: any problem yields "not_checked" and the answer is shown as usual.
import { SpendCap } from "./cap";
import { extractClaims } from "./claims";
import {
  allowedDecisionsUrl, ChoiceAnswer, DECISIONS_URL, DecisionsResponse, DEFAULT_DECISION_MODEL, decisionFallbackFromEnv, decisionInputPrice,
  decisionModelFromEnv, decisionsUrlFromEnv, logDecisionsFailure, postDecisions,
} from "../decisions";

export { DECISIONS_URL };
export const DEFAULT_MODEL = DEFAULT_DECISION_MODEL;
/** Listed input price for the default model, Microsoft-Decision-1.1, on OpenRouter (USD per token); output tokens are free. */
export const DEFAULT_PRICE_PER_TOKEN = decisionInputPrice(DEFAULT_DECISION_MODEL);
export const CONFIDENCE = 0.6;
/** A partly verified answer counts as verified at this mean confidence or above, unless a claim is contradicted. */
export const VERIFIED_CONFIDENCE = 0.9;
const TIMEOUT_MS = 8_000;
const MAX_EVIDENCE_CHARS = 40_000; // ~10K tokens, well inside the model's 32K context
const MAX_OUTPUT_CHARS = 12_000;

export type Verdict = "supported" | "contradicted" | "not_in_data";
export type ClaimCheck = { claim: string; verdict: Verdict | "uncertain"; confidence: number };
/** durationMs: from validateAnswer, wall time of the decisions call; the /api/validate route replaces it with the
 *  whole server-side route time and keeps the decisions call as upstreamMs. Set whenever a call was made.
 *  cached: set by the route when the result is replayed from its cache (the times stay the original ones).
 *  costUsd / model: the decisions call's reported cost, shown in the response's cost tooltip. */
export type Timing = { durationMs?: number; upstreamMs?: number; cached?: boolean; costUsd?: number; model?: string };
export type Validation = Timing & (
  | { status: "verified" | "partly" | "unverified"; confidence: number; claims: ClaimCheck[]; skippedClaims: number }
  | { status: "no_claims" }
  | { status: "not_checked"; reason: "disabled" | "limit" | "error" | "timeout" | "bad_response" | "refusal" | "unverified_outputs" });

export type ValidateInput = { question?: string; answer: string; outputs: unknown[] };

export type ValidatorConfig = {
  enabled: boolean;
  mode: "auto" | "manual";
  model: string;
  /** Tried once when the main model answers 429 or 5xx. */
  fallbackModel?: string | null;
  url: string;
  dailyUsd: number;
  apiKey?: string;
  pricePerToken: number;
};

/** Only OpenRouter, or a local mock upstream for development (never anything else, so the key can't be sent elsewhere). */
export const allowedUrl = allowedDecisionsUrl;

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ValidatorConfig {
  const url = decisionsUrlFromEnv(env);
  const daily = Number(env.VALIDATION_DAILY_USD ?? "0.5");
  const model = decisionModelFromEnv(env);
  const fallbackModel = decisionFallbackFromEnv(model, env);
  return {
    enabled: env.VALIDATION_ENABLED === "true",
    // Manual (a "Check this answer" button) unless explicitly set to auto: nothing is spent until a click.
    mode: env.VALIDATION_MODE === "auto" ? "auto" : "manual",
    model,
    fallbackModel,
    url,
    dailyUsd: Number.isFinite(daily) && daily >= 0 ? daily : 0.5,
    apiKey: env.OPENROUTER_API_KEY,
    // The reservation uses the dearer of the two, so a fallback call can't overshoot the cap; it settles to the reported cost.
    pricePerToken: Math.max(decisionInputPrice(model), fallbackModel ? decisionInputPrice(fallbackModel) : 0),
  };
}

// ---------- request ----------

/** Keep only what the checker needs from each run_code result, within a size budget. */
export function evidenceFrom(outputs: unknown[]): unknown[] {
  const kept: unknown[] = [];
  let total = 0;
  for (const raw of outputs) {
    let o: any = raw;
    if (typeof raw === "string") { try { o = JSON.parse(raw); } catch { o = raw; } }
    const slim = o && typeof o === "object" ? { ok: o.ok, result: o.result, error: o.error, logs: o.logs } : o;
    const s = JSON.stringify(slim) ?? "null";
    const tooBig = s.length > MAX_OUTPUT_CHARS;
    const item = tooBig ? `${s.slice(0, MAX_OUTPUT_CHARS)}…[truncated]` : slim;
    const size = tooBig ? MAX_OUTPUT_CHARS : s.length;
    if (total + size > MAX_EVIDENCE_CHARS) break;
    total += size;
    kept.push(item);
  }
  return kept;
}

const CRITERIA: Record<Verdict, string> = {
  supported: "The tool outputs contain values that match this claim (allow rounding, currency symbols and formatting differences).",
  contradicted: "The tool outputs contain values that conflict with this claim (a different number, name, order or ranking).",
  not_in_data: "The tool outputs say nothing about this claim, so it cannot be checked against them.",
};

export function buildRequest(model: string, input: { question?: string; outputs: unknown[] }, claims: string[]) {
  const questions: Record<string, { type: "choice"; instructions: string; criteria: Record<Verdict, string> }> = {};
  claims.forEach((claim, i) => {
    questions[`claim_${i + 1}`] = {
      type: "choice",
      instructions: `Judge this claim from the assistant's answer only against tool_outputs in the state, not general knowledge. Claim: ${JSON.stringify(claim)}`,
      criteria: CRITERIA,
    };
  });
  return {
    model,
    state: {
      user_question: input.question?.slice(0, 2_000) ?? "",
      tool_outputs: evidenceFrom(input.outputs),
    },
    questions,
  };
}

/** Rough input-token estimate (≈4 chars per token) used to reserve budget before the call. */
export const estimateTokens = (body: unknown) => Math.ceil(JSON.stringify(body).length / 4);

// ---------- response ----------

export function parseResponse(json: unknown, claims: string[]): { checks: ClaimCheck[]; costUsd?: number } | null {
  const r = DecisionsResponse.safeParse(json);
  if (!r.success) return null;
  const checks = claims.map((claim, i): ClaimCheck => {
    const a = ChoiceAnswer.safeParse(r.data.answers[`claim_${i + 1}`]);
    // Missing, refused or unexpected answers are "uncertain", never treated as supported.
    if (!a.success || !(a.data.choice in CRITERIA)) return { claim, verdict: "uncertain", confidence: 0 };
    const conf = a.data.confidence ?? a.data.probabilities?.[a.data.choice] ?? 0;
    const verdict = conf >= CONFIDENCE ? (a.data.choice as Verdict) : "uncertain";
    return { claim, verdict, confidence: round(conf) };
  });
  return { checks, costUsd: r.data.usage?.cost };
}

const round = (n: number) => Math.round(n * 100) / 100;

export function summarize(checks: ClaimCheck[], skippedClaims = 0): Validation {
  if (checks.length === 0) return { status: "no_claims" };
  const supported = checks.filter((c) => c.verdict === "supported").length;
  const contradicted = checks.some((c) => c.verdict === "contradicted");
  const confidence = round(checks.reduce((s, c) => s + c.confidence, 0) / checks.length);
  // Partly verified at 90%+ confidence reads as verified; a contradicted claim always keeps it partly verified.
  const status = supported === checks.length || (supported > 0 && !contradicted && confidence >= VERIFIED_CONFIDENCE)
    ? "verified" : supported === 0 ? "unverified" : "partly";
  return { status, confidence, claims: checks, skippedClaims };
}

// ---------- orchestration ----------

export type Deps = { fetch: typeof fetch; cap: SpendCap; timeoutMs?: number; now?: () => number; log?: typeof logDecisionsFailure };

export async function validateAnswer(input: ValidateInput, cfg: ValidatorConfig, deps: Deps): Promise<Validation> {
  if (!cfg.enabled || !cfg.apiKey) return { status: "not_checked", reason: "disabled" };
  const evidenceText = JSON.stringify(evidenceFrom(input.outputs));
  const { claims, dropped } = extractClaims(input.answer, evidenceText);
  if (claims.length === 0) return { status: "no_claims" };

  const body = buildRequest(cfg.model, input, claims);
  const estimate = estimateTokens(body) * cfg.pricePerToken;
  if (!deps.cap.reserve(estimate)) return { status: "not_checked", reason: "limit" };

  let actual: number | undefined;
  const log = deps.log ?? logDecisionsFailure;
  const now = deps.now ?? (() => performance.now());
  const t0 = now();
  const timed = (v: Validation): Validation => ({ ...v, durationMs: Math.round(now() - t0) });
  try {
    const reply = await postDecisions({
      check: "answer check", url: cfg.url, apiKey: cfg.apiKey, body, model: cfg.model, fallbackModel: cfg.fallbackModel,
      timeoutMs: deps.timeoutMs ?? TIMEOUT_MS, fetch: deps.fetch, now, log,
    });
    if (reply.kind === "error") {
      const e = reply.error;
      const name = e?.name;
      const reason = name === "TimeoutError" || name === "AbortError" ? "timeout" : "error";
      log({ check: "answer check", reason: reason === "error" ? "network" : reason, model: reply.model, url: cfg.url, ms: now() - t0, detail: `${name ?? "Error"}: ${e?.message ?? String(e)}` });
      return timed({ status: "not_checked", reason });
    }
    if (!reply.ok) {
      // A rejected request (4xx) is usually not billed; a 5xx may be. Keep the reservation either way (conservative).
      log({ check: "answer check", reason: "http", model: reply.model, url: cfg.url, ms: now() - t0, status: reply.status, detail: reply.text });
      return timed({ status: "not_checked", reason: "error" });
    }
    let json: unknown;
    try { json = JSON.parse(reply.text); } catch {
      log({ check: "answer check", reason: "bad_response", model: reply.model, url: cfg.url, ms: now() - t0, status: reply.status, detail: reply.text });
      return timed({ status: "not_checked", reason: "error" });
    }
    const parsed = parseResponse(json, claims);
    if (!parsed) {
      log({ check: "answer check", reason: "bad_response", model: reply.model, url: cfg.url, ms: now() - t0, status: reply.status, detail: reply.text });
      return timed({ status: "not_checked", reason: "bad_response" });
    }
    actual = parsed.costUsd;
    return timed({ ...summarize(parsed.checks, dropped), model: reply.model, ...(actual != null ? { costUsd: actual } : {}) });
  } finally {
    deps.cap.settle(estimate, actual);
  }
}
