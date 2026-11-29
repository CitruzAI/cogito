// Code-mode sandbox: transpile TS -> JS with esbuild, run in a fresh QuickJS (WASM) VM.
// The guest has no fs / process / require / fetch / timers. Only the bindings below exist.
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from "quickjs-emscripten";
import { transform } from "esbuild";
import { api, dbQuery, dbSchema, httpGetJson, MAX_CHARTS, MAX_PDFS, parseChart, parsePdf, type ChartSpec, type PdfRef, type PdfSpec } from "./bindings";
import { buildPdf, putPdf } from "./pdf";
import { currentTurnBudget } from "./turn-budget";
import { MAX_SEARCHES_PER_TURN, webSearch, webSearchAvailable, type WebSource } from "./websearch";
import { webQueryCheck } from "./guardrails/rules";
import type { FilesBinding } from "./files/binding";
import type { Provenance } from "./airlock/badges";

type Outcome = { ok: true; result: unknown } | { ok: false; error: string };
export type RunResult = Outcome & { logs: string[]; durationMs: number; charts?: ChartSpec[]; pdfs?: PdfRef[]; sources?: WebSource[] };

const TIMEOUT_MS = 20_000;
const CPU_BUDGET_MS = 5_000;
const MEMORY_LIMIT = 64 * 1024 * 1024;
const MAX_LOG_CHARS = 20_000;

type AsyncHost = (...args: any[]) => Promise<unknown>;
const asyncHost: Record<string, AsyncHost> = {
  "api.geocode": (n: string, c?: number) => api.geocode(n, c),
  "api.weather": (la: number, lo: number, d?: number) => api.weather(la, lo, d),
  "api.country": (n: string) => api.country(n),
  "api.getJson": (u: string) => httpGetJson(u),
};

// Guest-side prelude: builds `db`, `api`, `console` on top of raw JSON-string host functions.
const PRELUDE = `
const __fmt = (a) => typeof a === "string" ? a : (() => { try { return JSON.stringify(a, null, 2); } catch { return String(a); } })();
globalThis.console = {
  log: (...a) => __host_log(a.map(__fmt).join(" ")),
  info: (...a) => __host_log(a.map(__fmt).join(" ")),
  warn: (...a) => __host_log("[warn] " + a.map(__fmt).join(" ")),
  error: (...a) => __host_log("[error] " + a.map(__fmt).join(" ")),
};
globalThis.ui = {
  chart: (spec) => { __host_sync("ui.chart", JSON.stringify([spec])); },
  pdf: (spec) => { __host_sync("ui.pdf", JSON.stringify([spec])); },
};
globalThis.measure = (value, meta) => ({ value, ...(meta ?? {}), $measure: true });
globalThis.db = {
  query: (sql, params) => JSON.parse(__host_sync("db.query", JSON.stringify([sql, params ?? []]))),
  schema: () => JSON.parse(__host_sync("db.schema", "[]")),
};
const __call = (name) => async (...args) => JSON.parse(await __host_async(name, JSON.stringify(args)));
globalThis.api = { geocode: __call("api.geocode"), weather: __call("api.weather"), country: __call("api.country"), getJson: __call("api.getJson") };
`;
const WEB_PRELUDE = `globalThis.web = { search: __call("web.search") };`;
// Attachments of the current chat (lib/files/binding.ts). Sync host calls, like db.
const FILES_PRELUDE = `
const __files = (name) => (...args) => JSON.parse(__host_sync(name, JSON.stringify(args)));
globalThis.files = { list: __files("files.list"), query: __files("files.query"), rows: __files("files.rows"), text: __files("files.text"), json: __files("files.json") };
`;

/** One Capability Bridge call, as recorded on the host (SPEC 3.3 VCR recording). */
export type CapabilityCall = {
  bridge: string;
  provenance: Provenance;
  args: unknown[];
  /** The JSON the guest received; absent when the call failed. */
  response?: unknown;
  /** The error message the guest received instead. */
  error?: string;
  latency_ms: number;
  timestamp: string;
};

/**
 * Bridge provenance (SPEC 3.3). The music-store DB and the allow-listed public APIs are trusted internal sources.
 * Web search returns untrusted third-party text (tainted_web); uploaded files are user-supplied content (tainted_upload).
 */
export function provenanceOf(bridge: string): Provenance {
  return bridge === "web.search" ? "tainted_web" : bridge.startsWith("files.") ? "tainted_upload" : "trusted_internal";
}

export type RunOptions = {
  /** The current chat's attachments. Without it, files.list() is empty and reads fail with a clear message. */
  files?: FilesBinding;
  /** Called on the host for every Capability Bridge call (db.*, files.*, api.*, web.search). */
  onCall?: (call: CapabilityCall) => void;
  /**
   * Offline replay (SPEC 4): every bridge returns its recorded response instead of touching the DB, files or
   * network, and no PDF is built. Calls are matched by bridge name and arguments, in recorded order.
   */
  replay?: { calls: CapabilityCall[] };
};

/** A bridge stub over recorded calls: same name and arguments, taken in order; anything unrecorded fails loudly. */
export function replayBridges(calls: CapabilityCall[]) {
  const unused = calls.map((c) => ({ c, key: `${c.bridge}\u0000${JSON.stringify(c.args)}`, used: false }));
  return (bridge: string, args: unknown[]): unknown => {
    const key = `${bridge}\u0000${JSON.stringify(args)}`;
    const hit = unused.find((u) => !u.used && u.key === key);
    if (!hit) throw new Error(`replay: no recorded response for ${bridge}(${JSON.stringify(args).slice(1, -1)})`);
    hit.used = true;
    if (hit.c.error !== undefined) throw new Error(hit.c.error);
    return hit.c.response ?? null;
  };
}

function filesCall(files: FilesBinding | undefined, name: string, args: any[]): unknown {
  if (!files) {
    if (name === "files.list") return [];
    throw new Error("files: no files are attached to this chat");
  }
  switch (name) {
    case "files.list": return files.list();
    case "files.query": return files.query(args[0], args[1] ?? []);
    case "files.rows": return files.rows(args[0], args[1] ?? {});
    case "files.text": return files.text(args[0], args[1] ?? {});
    case "files.json": return files.json(args[0]) ?? null;
  }
  return undefined;
}


export async function transpile(code: string) {
  // Wrap in an async function so the model can use top-level `await` and `return`.
  const { code: js } = await transform(`globalThis.__main = async function __main() {\n${code}\n};`, {
    loader: "ts", target: "es2020",
  });
  return js;
}

export async function runCode(code: string, opts: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  const logs: string[] = [];
  const charts: ChartSpec[] = [];
  const pdfSpecs: PdfSpec[] = [];
  const sources: WebSource[] = [];
  // Search budget per user turn, not per run_code call: with MAX_STEPS=8 a per-call cap allowed 24 searches.
  const budget = currentTurnBudget() ?? { searches: 0 };
  let searching = 0;
  let logChars = 0;
  const record = (bridge: string, args: unknown[], t0: number, timestamp: string, out: { response?: unknown; error?: string }) => {
    try {
      opts.onCall?.({ bridge, provenance: provenanceOf(bridge), args, ...out, latency_ms: Math.round(performance.now() - t0), timestamp });
    } catch { /* a recorder must never break the run */ }
  };
  const done = (r: Outcome): RunResult => ({
    ...r, logs, durationMs: Date.now() - started,
    ...(charts.length ? { charts } : {}),
    ...(sources.length ? { sources } : {}),
  });
  const replayed = opts.replay ? replayBridges(opts.replay.calls) : undefined;
  const finalize = async (r: RunResult): Promise<RunResult> => {
    if (!pdfSpecs.length || replayed) return r;
    try {
      const pdfs: PdfRef[] = [];
      for (const spec of pdfSpecs) {
        const built = await buildPdf(spec);
        pdfs.push(putPdf(spec.title, built.pages, built.buffer));
      }
      return { ...r, pdfs };
    } catch (e) {
      // A failed run keeps its original error; a successful run that can't build the PDF becomes an error the model can fix.
      if (!r.ok) return r;
      return { logs: r.logs, durationMs: r.durationMs, charts: r.charts, pdfs: r.pdfs, sources: r.sources, ok: false, error: formatErr(e) };
    }
  };

  let js: string;
  try {
    js = await transpile(code);
  } catch (e) {
    return finalize(done({ ok: false, error: `TypeScript compile error: ${(e as Error).message}` }));
  }

  const QuickJS = await getQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT);
  runtime.setMaxStackSize(1024 * 1024);
  let cpuDeadline = Date.now() + CPU_BUDGET_MS;
  runtime.setInterruptHandler(() => Date.now() > cpuDeadline);
  const vm = runtime.newContext();
  let disposed = false;
  const pending = new Set<Promise<unknown>>();

  try {
    defineFn(vm, "__host_log", (msg) => {
      const s = vm.getString(msg);
      if (logChars < MAX_LOG_CHARS) { logs.push(s); logChars += s.length; }
    });
    defineFn(vm, "__host_sync", (nameH, argsH) => {
      const name = vm.getString(nameH);
      const args = JSON.parse(vm.getString(argsH));
      const t0 = performance.now();
      const at = new Date().toISOString();
      try {
        if (name === "ui.chart") {
          if (charts.length >= MAX_CHARTS) throw new Error(`ui.chart: at most ${MAX_CHARTS} charts per run`);
          charts.push(parseChart(args[0]));
          return vm.newString("null");
        }
        if (name === "ui.pdf") {
          if (pdfSpecs.length >= MAX_PDFS) throw new Error(`ui.pdf: at most ${MAX_PDFS} PDFs per run`);
          pdfSpecs.push(parsePdf(args[0]));
          return vm.newString("null");
        }
        const out = replayed ? replayed(name, args)
          : name === "db.query" ? dbQuery(args[0], args[1])
          : name === "db.schema" ? dbSchema()
          : name.startsWith("files.") ? filesCall(opts.files, name, args)
          : undefined;
        if (out === undefined) throw new Error(`Unknown binding ${name}`);
        const json = JSON.stringify(out);
        record(name, args, t0, at, { response: JSON.parse(json) });
        return vm.newString(json);
      } catch (e) {
        if (!name.startsWith("ui.")) record(name, args, t0, at, { error: (e as Error).message });
        return { error: vm.newError((e as Error).message) };
      }
    });
    const hosts: Record<string, AsyncHost> = replayed
      ? new Proxy({}, { get: (_t, name: string) => async (...a: unknown[]) => replayed(name, a) })
      : { ...asyncHost };
    if (!replayed) hosts["web.search"] = async (objective: unknown, queries: unknown, max?: unknown) => {
      if (!webSearchAvailable()) throw new Error("web search unavailable");
      // Scope guard: queries about stocks/investing or politics/geopolitics are refused before any HTTP call.
      const denied = webQueryCheck([objective, ...(Array.isArray(queries) ? queries : [queries])].map((q) => (typeof q === "string" ? q : "")).join("\n"));
      if (denied) throw new Error(`web.search refused: ${denied.category} topics are out of scope. Do not search for this; decline the request as the scope rules say.`);
      if (budget.searches >= MAX_SEARCHES_PER_TURN) throw new Error(`web.search: at most ${MAX_SEARCHES_PER_TURN} searches per question; answer with what you have`);
      budget.searches++;
      searching++;
      const out = await webSearch(objective, queries, max).finally(() => { searching--; });
      for (const hit of out.results) {
        if (!sources.some((s) => s.url === hit.url)) {
          sources.push({ title: hit.title, url: hit.url, ...(hit.published ? { published: hit.published } : {}) });
        }
      }
      return out;
    };

    defineFn(vm, "__host_async", (nameH, argsH) => {
      const name = vm.getString(nameH);
      const args = JSON.parse(vm.getString(argsH));
      const deferred = vm.newPromise();
      const fn = hosts[name];
      const t0 = performance.now();
      const at = new Date().toISOString();
      const p = (fn ? fn(...args) : Promise.reject(new Error(`Unknown binding ${name}`)))
        .then(
          (v) => {
            const json = JSON.stringify(v ?? null);
            record(name, args, t0, at, { response: JSON.parse(json) });
            if (!disposed) { const h = vm.newString(json); deferred.resolve(h); h.dispose(); }
          },
          (e) => {
            record(name, args, t0, at, { error: (e as Error).message });
            if (!disposed) { const h = vm.newError((e as Error).message); deferred.reject(h); h.dispose(); }
          },
        )
        .finally(() => {
          pending.delete(p);
          if (!disposed) { cpuDeadline = Date.now() + CPU_BUDGET_MS; runtime.executePendingJobs(); }
        });
      pending.add(p);
      return deferred.handle;
    });

    unwrap(vm, vm.evalCode(PRELUDE + FILES_PRELUDE + (replayed || webSearchAvailable() ? WEB_PRELUDE : ""), "prelude.js")).dispose();
    unwrap(vm, vm.evalCode(js, "main.js")).dispose();
    const promiseH = unwrap(vm, vm.evalCode("globalThis.__main()", "run.js"));
    const settled = vm.resolvePromise(promiseH);
    promiseH.dispose();
    runtime.executePendingJobs();

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), TIMEOUT_MS); });
    const outcome = await Promise.race([settled, timeout]);
    clearTimeout(timer);
    if (outcome === "timeout") {
      const error = searching > 0 ? `web search timed out (the code ran out of its ${TIMEOUT_MS / 1000}s budget while a search was still running)` : `Timed out after ${TIMEOUT_MS}ms`;
      return finalize(done({ ok: false, error }));
    }
    if (outcome.error) {
      const err = vm.dump(outcome.error);
      outcome.error.dispose();
      return finalize(done({ ok: false, error: formatErr(err) }));
    }
    const result = vm.dump(outcome.value);
    outcome.value.dispose();
    return finalize(done({ ok: true, result: result ?? null }));
  } catch (e) {
    return finalize(done({ ok: false, error: formatErr(e) }));
  } finally {
    await Promise.allSettled([...pending]);
    disposed = true;
    opts.files?.close();
    try { vm.dispose(); runtime.dispose(); } catch { /* leaked handles on error paths; VM is discarded anyway */ }
  }
}

function defineFn(vm: QuickJSContext, name: string, fn: (...args: QuickJSHandle[]) => any) {
  const h = vm.newFunction(name, fn);
  vm.setProp(vm.global, name, h);
  h.dispose();
}

function unwrap(vm: QuickJSContext, r: ReturnType<QuickJSContext["evalCode"]>): QuickJSHandle {
  if (r.error) {
    const err = vm.dump(r.error);
    r.error.dispose();
    throw new GuestError(formatErr(err));
  }
  return r.value;
}

class GuestError extends Error {}

function formatErr(e: unknown): string {
  if (e instanceof GuestError) return e.message;
  if (e && typeof e === "object" && "message" in e) {
    const o = e as { name?: string; message: string; stack?: string };
    const msg = `${o.name ?? "Error"}: ${o.message}`;
    return o.message === "interrupted" ? `${msg} (CPU budget of ${CPU_BUDGET_MS}ms exceeded)` : msg;
  }
  return String(e);
}
