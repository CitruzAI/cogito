// Shared bits for OpenRouter's Decisions API (a calibrated decision model: Microsoft-Decision-1.1 by default, Bison-1 as
// the fallback when it is rate-limited or down). Two callers use it: the input scope check (lib/guardrails/classifier.ts)
// and the answer check (lib/validation/validator.ts). Same endpoint, same key (OPENROUTER_API_KEY), same dev mock
// (VALIDATION_URL), same request and response shape for both models (choice questions with instructions and criteria).
import { z } from "zod";
import { startGeneration, type Generation } from "./tracing/langfuse";

export const DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions";
export const DEFAULT_DECISION_MODEL = "microsoft/microsoft-decision-1.1";
/** Tried once when the main decision model answers 429 or 5xx. DECISION_FALLBACK_MODEL overrides; "off" disables. */
export const DEFAULT_FALLBACK_DECISION_MODEL = "baseten/bison-1";

/** Listed OpenRouter input prices (USD per token); output tokens are free for both. Unknown models: the higher one. */
export const DECISION_INPUT_PRICES: Record<string, number> = {
  "microsoft/microsoft-decision-1.1": 0.042 / 1_000_000,
  "baseten/bison-1": 0.1 / 1_000_000,
};
export const decisionInputPrice = (model: string) => DECISION_INPUT_PRICES[model] ?? Math.max(...Object.values(DECISION_INPUT_PRICES));

/** Only OpenRouter, or a local mock upstream for development (never anything else, so the key can't be sent elsewhere). */
export function allowedDecisionsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && u.hostname === "openrouter.ai") return true;
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch { return false; }
}

/** VALIDATION_URL (dev only: the local mock) if allowed, else the real endpoint. */
export const decisionsUrlFromEnv = (env: NodeJS.ProcessEnv = process.env) =>
  env.VALIDATION_URL && allowedDecisionsUrl(env.VALIDATION_URL) ? env.VALIDATION_URL : DECISIONS_URL;

/** VALIDATION_MODEL, else Microsoft-Decision-1.1. */
export const decisionModelFromEnv = (env: NodeJS.ProcessEnv = process.env) => env.VALIDATION_MODEL?.trim() || DEFAULT_DECISION_MODEL;

/** DECISION_FALLBACK_MODEL ("off" or "none" for no fallback), else Bison-1; null when it would be the main model itself. */
export function decisionFallbackFromEnv(primary: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.DECISION_FALLBACK_MODEL?.trim();
  const m = raw === undefined || raw === "" ? DEFAULT_FALLBACK_DECISION_MODEL : raw;
  return /^(off|none)$/i.test(m) || m === primary ? null : m;
}

export const ChoiceAnswer = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number()).optional(),
  confidence: z.number().optional(),
});
const AnyAnswer = z.object({ type: z.string() }).passthrough();
export const DecisionsResponse = z.object({
  answers: z.record(z.string(), AnyAnswer),
  model: z.string().optional(),
  usage: z.object({ cost: z.number().optional(), input_tokens: z.number().optional() }).passthrough().optional(),
});

/** The picked choice and its confidence (the model's own, else the choice's probability, else 0), if it is one of `allowed`. */
export function readChoice<T extends string>(answer: unknown, allowed: readonly T[]): { choice: T; confidence: number } | null {
  const a = ChoiceAnswer.safeParse(answer);
  if (!a.success || !(allowed as readonly string[]).includes(a.data.choice)) return null;
  return { choice: a.data.choice as T, confidence: a.data.confidence ?? a.data.probabilities?.[a.data.choice] ?? 0 };
}

// ---------- failure logging ----------

export const ERROR_BODY_MAX = 500;

/** Upstream text, safe for a log line: key-like strings blanked, whitespace collapsed, cut to `max` characters. */
export function redactForLog(text: string, max = ERROR_BODY_MAX): string {
  const clean = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted-key]")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max)}…(${clean.length - max} more chars)` : clean;
}

/** Where the call went, without query string or credentials. */
export function endpointForLog(url: string): string {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return "invalid-url"; }
}

export type DecisionsFailure = {
  /** Which caller: "scope check" or "answer check". */
  check: string;
  reason: string;
  model: string;
  url: string;
  ms: number;
  status?: number;
  /** Upstream response text (error body) or the thrown error's message. */
  detail?: string;
  /** Set when the call is retried on another model right after this failure. */
  fallingBackTo?: string;
};

/**
 * One line per failed Decisions API call, with the HTTP status, the upstream error text (redacted, truncated), the
 * model and the endpoint. Never the request body, headers or key, and never the user's message.
 */
export function logDecisionsFailure(f: DecisionsFailure, warn: (line: string) => void = (l) => console.warn(l)) {
  const parts = [
    `[decisions] ${f.check} failed: ${f.reason}`,
    f.status != null ? `status=${f.status}` : null,
    `model=${f.model}`,
    `endpoint=${endpointForLog(f.url)}`,
    `${Math.round(f.ms)}ms`,
    f.detail ? `error=${JSON.stringify(redactForLog(f.detail))}` : null,
    f.fallingBackTo ? `-> retrying on ${f.fallingBackTo}` : null,
  ];
  warn(parts.filter(Boolean).join(" "));
}

/** The response text for a log line; never throws. */
export async function responseTextForLog(res: Response): Promise<string> {
  try { return await res.text(); } catch (e) { return `(could not read body: ${(e as Error)?.message ?? "unknown"})`; }
}

// ---------- calling, with one fallback ----------

/** Closes the call's trace step: the answers with their cost, or why it failed. */
function endStep(gen: Generation | undefined, res: Response, text: string) {
  if (!gen) return;
  if (!res.ok) { gen.fail(`HTTP ${res.status}`, { output: text }); return; }
  let json: unknown;
  try { json = JSON.parse(text); } catch { /* reported as a bad response below */ }
  const r = DecisionsResponse.safeParse(json);
  if (r.success) gen.end({ output: r.data.answers, inputTokens: r.data.usage?.input_tokens, costUsd: r.data.usage?.cost });
  else gen.fail("unexpected response", { output: text });
}

/** Rate-limited or a server-side problem: worth one try on the fallback model. Other 4xx would fail there too. */
export const shouldFallBack = (status: number) => status === 429 || status >= 500;
/** Don't start a fallback call with less than this left of the caller's time budget. */
export const MIN_FALLBACK_MS = 500;

export type DecisionsCall = {
  check: string;
  url: string;
  apiKey: string;
  /** Request body; `model` is set per attempt. */
  body: Record<string, unknown>;
  model: string;
  fallbackModel?: string | null;
  /** Budget for the whole call, fallback included. */
  timeoutMs: number;
  fetch: typeof fetch;
  now?: () => number;
  log?: typeof logDecisionsFailure;
};

export type DecisionsReply =
  | { kind: "response"; ok: boolean; status: number; text: string; model: string; fellBack: boolean }
  | { kind: "error"; error: Error; model: string; fellBack: boolean };

/**
 * POST to the Decisions API with the main model; on 429 or 5xx, log it and try the fallback model once within the same
 * time budget. A timeout or network error is returned as is (no fallback: the budget is usually spent by then).
 */
export async function postDecisions(c: DecisionsCall): Promise<DecisionsReply> {
  const now = c.now ?? (() => performance.now());
  const log = c.log ?? logDecisionsFailure;
  const deadline = now() + c.timeoutMs;
  const models = [c.model, ...(c.fallbackModel ? [c.fallbackModel] : [])];
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const started = now();
    const fellBack = i > 0;
    const gen = startGeneration(c.check, { model, input: c.body });
    try {
      const res = await c.fetch(c.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${c.apiKey}`, "Content-Type": "application/json", "X-Title": "codemode-agent-poc" },
        body: JSON.stringify({ ...c.body, model }),
        signal: AbortSignal.timeout(Math.max(1, Math.round(deadline - now()))),
      });
      const text = await responseTextForLog(res);
      endStep(gen, res, text);
      const next = models[i + 1];
      if (!res.ok && next && shouldFallBack(res.status) && deadline - now() >= MIN_FALLBACK_MS) {
        log({ check: c.check, reason: "http", model, url: c.url, ms: now() - started, status: res.status, detail: text, fallingBackTo: next });
        continue;
      }
      return { kind: "response", ok: res.ok, status: res.status, text, model, fellBack };
    } catch (e) {
      gen?.fail(e);
      return { kind: "error", error: e as Error, model, fellBack };
    }
  }
  /* c8 ignore next */
  throw new Error("unreachable");
}
