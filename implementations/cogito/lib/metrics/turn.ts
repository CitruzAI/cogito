// Response metrics: how long a turn took and what its model calls cost, as OpenRouter reported them.
// One AsyncLocalStorage context per agent run collects every metered call (main LLM steps, retries, fallbacks,
// the scope check); the run's end saves the total in SQLite so the chat can show it next to Copy, also after reload.
import { AsyncLocalStorage } from "node:async_hooks";
import type Database from "better-sqlite3";
import { Observable, type Subscription } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { appDb } from "../appdb";
import { startGeneration } from "../tracing/langfuse";

/** One model call. costUsd is null when the provider didn't report a cost. */
export type CallCost = {
  label: string; model: string; costUsd: number | null; inputTokens?: number; outputTokens?: number;
  /** Set when the call failed and the turn went on without it (e.g. the scope check timed out): why. */
  skipped?: string;
};
export type TurnMetrics = { turn: number; durationMs: number; costUsd: number; complete: boolean; calls: CallCost[]; airlock?: import("../airlock/store").AirlockTurn };

type Collector = { calls: CallCost[] };
const als = new AsyncLocalStorage<Collector>();

export function recordCall(call: CallCost) {
  als.getStore()?.calls.push(call);
}

export function withCollector<T>(c: Collector, fn: () => T): T {
  return als.run(c, fn);
}

/** Sum of the reported costs; `complete` is false when any call has no cost (the UI then shows "~"). */
export function totals(calls: CallCost[]): { costUsd: number; complete: boolean } {
  let costUsd = 0;
  let complete = true;
  for (const c of calls) {
    if (c.costUsd == null) complete = false;
    else costUsd += c.costUsd;
  }
  return { costUsd, complete };
}

// ---------- metering the main model ----------

type Usage = { inputTokens?: { total?: number } | number; outputTokens?: { total?: number } | number };
const tokens = (v: Usage["inputTokens"]) => (typeof v === "number" ? v : v?.total);

function costFrom(providerMetadata: unknown): number | null {
  const cost = (providerMetadata as { openrouter?: { usage?: { cost?: unknown } } } | undefined)?.openrouter?.usage?.cost;
  return typeof cost === "number" && Number.isFinite(cost) ? cost : null;
}

type StreamPart = { type: string; modelId?: string; usage?: Usage; providerMetadata?: unknown; delta?: string; toolName?: string; input?: unknown; error?: unknown };
type ContentPart = { type: string; text?: string; toolName?: string; input?: unknown };
type Model = {
  modelId: string;
  doStream(opts: unknown): Promise<{ stream: ReadableStream<StreamPart> } & Record<string, unknown>>;
  doGenerate(opts: unknown): Promise<{ content?: ContentPart[]; usage?: Usage; providerMetadata?: unknown; response?: { modelId?: string } } & Record<string, unknown>>;
};

/** What the model wrote, for the trace: plain text, or an object when there is reasoning or a tool call too. */
function outputOf(parts: ContentPart[]) {
  const all = (type: string) => parts.filter((p) => p.type === type).map((p) => p.text ?? "").join("");
  const text = all("text");
  const reasoning = all("reasoning");
  const toolCalls = parts.filter((p) => p.type === "tool-call").map((p) => ({ name: p.toolName, input: p.input }));
  if (!reasoning && !toolCalls.length) return text;
  return { ...(text ? { text } : {}), ...(reasoning ? { reasoning } : {}), ...(toolCalls.length ? { toolCalls } : {}) };
}

/** Wraps an AI SDK language model so each call records its OpenRouter cost into the current turn, and its step in the trace. */
export function metered<M extends object>(model: M, label = "Main LLM"): M {
  const m = model as unknown as Model;
  const doStream = async (opts: unknown) => {
    const gen = startGeneration(label, { model: m.modelId, input: (opts as { prompt?: unknown } | undefined)?.prompt });
    const res = await m.doStream(opts).catch((e) => { gen?.fail(e); throw e; });
    let modelId = m.modelId;
    let done = false;
    const written: ContentPart[] = [];
    const stream = res.stream.pipeThrough(new TransformStream<StreamPart, StreamPart>({
      transform(part, ctl) {
        if (part.type === "response-metadata" && part.modelId) modelId = part.modelId;
        if (gen && (part.type === "text-delta" || part.type === "reasoning-delta" || part.type === "tool-call")) {
          gen.firstToken();
          written.push({ type: part.type.replace("-delta", ""), text: part.delta, toolName: part.toolName, input: part.input });
        }
        if (part.type === "error") gen?.fail(part.error, { output: outputOf(written), model: modelId });
        if (part.type === "finish" && !done) {
          done = true;
          const call = { model: modelId, costUsd: costFrom(part.providerMetadata), inputTokens: tokens(part.usage?.inputTokens), outputTokens: tokens(part.usage?.outputTokens) };
          recordCall({ label, ...call });
          gen?.end({ ...call, output: outputOf(written) });
        }
        ctl.enqueue(part);
      },
      flush() {
        // A stream that ended without a finish part (aborted, errored) was still a call, with an unknown cost.
        if (done) return;
        recordCall({ label, model: modelId, costUsd: null });
        gen?.fail("the stream ended early", { output: outputOf(written), model: modelId });
      },
    }));
    return { ...res, stream };
  };
  const doGenerate = async (opts: unknown) => {
    const gen = startGeneration(label, { model: m.modelId, input: (opts as { prompt?: unknown } | undefined)?.prompt });
    const res = await m.doGenerate(opts).catch((e) => { gen?.fail(e); throw e; });
    const call = { model: res.response?.modelId ?? m.modelId, costUsd: costFrom(res.providerMetadata), inputTokens: tokens(res.usage?.inputTokens), outputTokens: tokens(res.usage?.outputTokens) };
    recordCall({ label, ...call });
    gen?.end({ ...call, output: outputOf(res.content ?? []) });
    return res;
  };
  return new Proxy(model, {
    get(target, prop) {
      if (prop === "doStream") return doStream;
      if (prop === "doGenerate") return doGenerate;
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

// ---------- storage ----------

export class MetricsStore {
  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS turn_metrics (
      owner TEXT NOT NULL, thread_id TEXT NOT NULL, turn INTEGER NOT NULL, run_id TEXT NOT NULL,
      duration_ms INTEGER NOT NULL, cost_usd REAL NOT NULL, complete INTEGER NOT NULL, calls TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY (owner, thread_id, turn))`);
  }

  /** A regenerated or retried turn replaces the earlier figures for that turn. */
  save(owner: string, threadId: string, runId: string, m: TurnMetrics) {
    this.db.prepare(`INSERT INTO turn_metrics (owner, thread_id, turn, run_id, duration_ms, cost_usd, complete, calls, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner, thread_id, turn) DO UPDATE SET run_id = excluded.run_id, duration_ms = excluded.duration_ms,
        cost_usd = excluded.cost_usd, complete = excluded.complete, calls = excluded.calls, created_at = excluded.created_at`)
      .run(owner, threadId, m.turn, runId, m.durationMs, m.costUsd, m.complete ? 1 : 0, JSON.stringify(m.calls), new Date().toISOString());
  }

  list(owner: string, threadId: string): TurnMetrics[] {
    const rows = this.db.prepare("SELECT turn, duration_ms, cost_usd, complete, calls FROM turn_metrics WHERE owner = ? AND thread_id = ? ORDER BY turn")
      .all(owner, threadId) as { turn: number; duration_ms: number; cost_usd: number; complete: number; calls: string }[];
    return rows.map((r) => ({ turn: r.turn, durationMs: r.duration_ms, costUsd: r.cost_usd, complete: !!r.complete, calls: JSON.parse(r.calls) }));
  }
}

let store: MetricsStore | undefined;
export const metricsStore = () => (store ??= new MetricsStore(appDb()));

/** Which turn a run answers: the number of user messages it was sent with (1 for the first question). */
export const turnIndex = (input: Pick<RunAgentInput, "messages">) => input.messages.filter((m) => m.role === "user").length;

/**
 * Outermost AG-UI middleware: times the run, collects the cost of every model call made while it runs, and saves
 * the result just before RUN_FINISHED reaches the client, so the client can fetch it as soon as the run ends.
 */
export function turnMetricsMiddleware(owner: string, store: () => Pick<MetricsStore, "save"> = metricsStore, now = () => performance.now()) {
  return (input: RunAgentInput, next: AbstractAgent) =>
    new Observable<BaseEvent>((sub) => {
      const started = now();
      const collector: Collector = { calls: [] };
      let saved = false;
      const save = () => {
        if (saved) return;
        saved = true;
        const { costUsd, complete } = totals(collector.calls);
        try {
          store().save(owner, input.threadId, input.runId, { turn: turnIndex(input), durationMs: Math.round(now() - started), costUsd, complete, calls: collector.calls });
        } catch (e) {
          console.error("[metrics] save failed:", (e as Error).message);
        }
      };
      let inner: Subscription | undefined;
      withCollector(collector, () => {
        inner = next.run(input).subscribe({
          next: (e) => {
            if (e.type === EventType.RUN_FINISHED) save();
            sub.next(e);
          },
          error: (err) => { save(); sub.error(err); },
          complete: () => { save(); sub.complete(); },
        });
      });
      return () => inner?.unsubscribe();
    });
}

/**
 * Records the scope check's cost from its verdict (only when the classifier model actually ran). A fail-open
 * (the classifier errored or timed out) is recorded as a skipped call, so the answer can show that it wasn't checked.
 */
export function recordScopeVerdict(v: { source?: string; costUsd?: number; reason?: string; model?: string }, configured: string) {
  // The fallback decision model's name when it answered instead of the configured one.
  const model = v.model ?? configured;
  if (v.source === "fail_open") {
    if (v.reason !== "disabled") recordCall({ label: "Scope check", model, costUsd: 0, skipped: v.reason ?? "error" });
    return;
  }
  if (v.source !== "classifier" && v.source !== "low_confidence" && typeof v.costUsd !== "number") return;
  recordCall({ label: "Scope check", model, costUsd: typeof v.costUsd === "number" ? v.costUsd : null });
}
