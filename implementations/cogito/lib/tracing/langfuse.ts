// Langfuse tracing: one trace per chat turn (lib/tracing/middleware.ts opens it), with a step for each door, model
// call and code run. Off unless LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set. The helpers here (step,
// startGeneration) do nothing outside a traced turn, so evals, scripts and tests run untraced.
// Tracing is best effort: a failure in here is logged and never reaches the chat.
// The OpenTelemetry provider is private to this file, so no other library's spans end up in Langfuse.
import { AsyncLocalStorage } from "node:async_hooks";
import { LangfuseClient } from "@langfuse/client";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { LangfuseOtelSpanAttributes, setLangfuseTracerProvider, startObservation, type LangfuseAgent, type LangfuseGeneration, type LangfuseObservationAttributes, type LangfuseSpan } from "@langfuse/tracing";
import { BasicTracerProvider, type SpanExporter } from "@opentelemetry/sdk-trace-base";

export type LangfuseConfig = { publicKey: string; secretKey: string; baseUrl: string; environment?: string; release?: string };
export type Score = { name: string; value: string; dataType: "CATEGORICAL" };
export type StepType = "span" | "tool" | "guardrail";
type Observation = LangfuseAgent | LangfuseSpan | LangfuseGeneration;

export function langfuseConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LangfuseConfig | null {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) return null;
  const environment = (env.LANGFUSE_TRACING_ENVIRONMENT || env.RAILWAY_ENVIRONMENT_NAME)?.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  const release = (env.LANGFUSE_RELEASE || env.RAILWAY_GIT_COMMIT_SHA)?.trim();
  return {
    publicKey, secretKey,
    baseUrl: (env.LANGFUSE_BASE_URL?.trim() || "https://cloud.langfuse.com").replace(/\/+$/, ""),
    ...(environment ? { environment } : {}), ...(release ? { release } : {}),
  };
}

// ---------- what may be sent ----------

const redact = (s: string) => s
  .replace(/data:([\w.+-]+\/[\w.+-]+);base64,[A-Za-z0-9+/=_-]+/g, "[$1 removed]")
  .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
  .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted-key]");

/** A copy that is safe to send: file bytes (attached images) become a placeholder and key-like strings are blanked. */
export function cleanForTrace(value: unknown): unknown {
  if (typeof value === "string") return redact(value);
  if (value === null || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[${value.byteLength} bytes removed]`;
  if (value instanceof URL || value instanceof Date) return redact(String(value instanceof Date ? value.toISOString() : value.href));
  if (Array.isArray(value)) return value.map(cleanForTrace);
  const o = value as Record<string, unknown>;
  const isFile = typeof o.mediaType === "string" && "data" in o;
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, isFile && k === "data" ? `[${o.mediaType} removed]` : cleanForTrace(v)]));
}

// ---------- the connection ----------

/** Who and which chat a turn belongs to; set on every step so each one can be filtered on its own. */
export type TurnIds = { sessionId: string; userId: string };
export type Langfuse = {
  start(name: string, attributes: LangfuseObservationAttributes): Observation;
  score(root: Observation, score: Score): void;
  /** Sends everything recorded so far. */
  flush(): Promise<void>;
};

/** `exporter`, `score` and `flushScores` stand in for the network in tests. */
export function createLangfuse(cfg: LangfuseConfig, deps: { exporter?: SpanExporter; score?: Langfuse["score"]; flushScores?: () => Promise<void> } = {}): Langfuse {
  const provider = new BasicTracerProvider({
    spanProcessors: [new LangfuseSpanProcessor({ ...cfg, ...(deps.exporter ? { exporter: deps.exporter } : {}), mediaUploadEnabled: false })],
  });
  setLangfuseTracerProvider(provider);
  const client = deps.score ? undefined : new LangfuseClient({ publicKey: cfg.publicKey, secretKey: cfg.secretKey, baseUrl: cfg.baseUrl });
  return {
    start: (name, attributes) => startObservation(name, attributes, { asType: "agent" }),
    score: deps.score ?? ((root, score) => client!.score.trace(root, score)),
    flush: async () => { await Promise.all([provider.forceFlush(), deps.flushScores ? deps.flushScores() : client?.score.flush()]); },
  };
}

let shared: Langfuse | null | undefined;
/** The app's connection, made on first use; null when Langfuse isn't configured. */
export function langfuse(): Langfuse | null {
  if (shared === undefined) {
    const cfg = langfuseConfigFromEnv();
    shared = (cfg && safely(() => createLangfuse(cfg))) ?? null;
  }
  return shared;
}

/** Startup check: one line for the deploy log that says whether the keys work (never the keys themselves). */
export async function probeLangfuse(cfg: LangfuseConfig, fetchFn: typeof fetch = fetch): Promise<string> {
  const failed = (why: string) => `[langfuse] ${cfg.baseUrl} check failed: ${why}. Chats still work; traces may be missing.`;
  try {
    const res = await fetchFn(`${cfg.baseUrl}/api/public/projects`, {
      headers: { authorization: `Basic ${Buffer.from(`${cfg.publicKey}:${cfg.secretKey}`).toString("base64")}` },
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? `[langfuse] tracing chat turns to ${cfg.baseUrl}: keys ok` : failed(`HTTP ${res.status}`);
  } catch (e) {
    return failed(messageOf(e));
  }
}

// ---------- steps inside a turn ----------

const messageOf = (e: unknown) => redact(e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e) ?? "unknown error").slice(0, 500);

/** Runs tracing code; an error in it is logged, never thrown. */
export function safely<T>(fn: () => T): T | undefined {
  try { return fn(); } catch (e) { console.error("[langfuse] tracing error:", messageOf(e)); return undefined; }
}

/** An open trace. Steps still open when the turn ends are closed with it, and nothing can be added afterwards. */
export class TurnTrace {
  private open = new Set<Observation>();
  private ended = false;
  constructor(readonly root: Observation, private ids: TurnIds) { this.tag(root); }

  private tag(o: Observation) {
    o.otelSpan.setAttribute(LangfuseOtelSpanAttributes.TRACE_SESSION_ID, this.ids.sessionId);
    o.otelSpan.setAttribute(LangfuseOtelSpanAttributes.TRACE_USER_ID, this.ids.userId);
  }
  add(make: () => Observation): Observation | undefined {
    if (this.ended) return undefined;
    const o = make();
    this.tag(o);
    this.open.add(o);
    return o;
  }
  close(o: Observation, attributes: LangfuseObservationAttributes) {
    if (!this.open.delete(o)) return;
    o.update(attributes);
    o.end();
  }
  end(attributes: LangfuseObservationAttributes) {
    if (this.ended) return;
    this.ended = true;
    for (const o of this.open) { o.update({ level: "WARNING", statusMessage: "still running when the turn ended" }); o.end(); }
    this.open.clear();
    this.root.update(attributes);
    this.root.end();
  }
}

const als = new AsyncLocalStorage<{ turn: TurnTrace; parent: Observation }>();

/** Runs `fn` with `turn` as the current trace: steps started in it, also later from async work, are added to it. */
export const withTurnTrace = <T>(turn: TurnTrace, fn: () => T): T => als.run({ turn, parent: turn.root }, fn);

/** Runs `fn` as a step of the current turn; steps started inside it are nested under it. `output` picks what to show. */
export async function step<T>(name: string, type: StepType, input: unknown, fn: () => Promise<T>, output: (result: T) => unknown = (r) => r): Promise<T> {
  const at = als.getStore();
  const obs = at && safely(() => at.turn.add(() => at.parent.startObservation(name, { input: cleanForTrace(input) }, { asType: type as "span" })));
  if (!at || !obs) return fn();
  let result: T;
  try {
    result = await als.run({ turn: at.turn, parent: obs }, fn);
  } catch (e) {
    safely(() => at.turn.close(obs, { level: "ERROR", statusMessage: messageOf(e) }));
    throw e;
  }
  safely(() => at.turn.close(obs, { output: cleanForTrace(output(result)) }));
  return result;
}

export type GenerationEnd = { output?: unknown; model?: string; inputTokens?: number; outputTokens?: number; costUsd?: number | null };
export type Generation = { firstToken(): void; end(r: GenerationEnd): void; fail(error: unknown, r?: GenerationEnd): void };

/** Starts a model call in the current turn. A cost the provider didn't report is left out, so Langfuse can estimate it. */
export function startGeneration(name: string, call: { model: string; input: unknown }): Generation | undefined {
  const at = als.getStore();
  const obs = at && safely(() => at.turn.add(() => at.parent.startObservation(name, { model: call.model, input: cleanForTrace(call.input) }, { asType: "generation" })));
  if (!at || !obs) return undefined;
  let firstAt: Date | undefined;
  const close = (r: GenerationEnd, extra: LangfuseObservationAttributes = {}) => {
    safely(() => {
      const usage = { ...(r.inputTokens != null ? { input: r.inputTokens } : {}), ...(r.outputTokens != null ? { output: r.outputTokens } : {}) };
      at.turn.close(obs, {
        ...(r.output !== undefined ? { output: cleanForTrace(r.output) } : {}),
        ...(r.model ? { model: r.model } : {}),
        ...(Object.keys(usage).length ? { usageDetails: usage } : {}),
        ...(r.costUsd != null ? { costDetails: { total: r.costUsd } } : {}),
        ...(firstAt ? { completionStartTime: firstAt } : {}),
        ...extra,
      });
    });
  };
  return {
    firstToken: () => { firstAt ??= new Date(); },
    end: (r) => close(r),
    fail: (e, r = {}) => close(r, { level: "ERROR", statusMessage: messageOf(e) }),
  };
}
