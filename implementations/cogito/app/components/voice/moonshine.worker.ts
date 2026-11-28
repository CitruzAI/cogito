/// <reference lib="webworker" />
// Speech-to-text worker: loads Moonshine once (WebGPU when available, WASM otherwise) and transcribes 16 kHz mono audio.
// Model files are cached by the browser (Cache API), so only the first use downloads them.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import { VOICE_DTYPES, VOICE_MODEL, VOICE_MODEL_HOST } from "./config";

export type WorkerIn = { type: "load" } | { type: "transcribe"; id: number; audio: Float32Array };
export type WorkerOut =
  | { type: "progress"; loaded: number; total: number }
  | { type: "ready"; device: "webgpu" | "wasm"; ms: number }
  | { type: "result"; id: number; text: string; ms: number }
  | { type: "error"; id?: number; message: string };

const post = (m: WorkerOut) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

env.allowLocalModels = false;
env.remoteHost = VOICE_MODEL_HOST.endsWith("/") ? VOICE_MODEL_HOST : `${VOICE_MODEL_HOST}/`;
// The ONNX Runtime WASM files are served by this app (scripts/copy-ort.mjs puts them in public/ort/<version>/),
// not from a CDN, so the CSP stays tight. Keep the file variant Transformers.js picked for this browser.
env.useWasmCache = false;
{
  const wasm = env.backends.onnx.wasm as { wasmPaths?: { mjs?: string; wasm?: string } | string } | undefined;
  const version = (env.backends.onnx as { versions?: { web?: string } }).versions?.web;
  const paths = wasm?.wasmPaths;
  if (wasm && version && paths && typeof paths === "object") {
    const local = (u?: string) => (u ? `${self.location.origin}/ort/${version}/${u.split("/").pop()}` : u);
    wasm.wasmPaths = { mjs: local(paths.mjs), wasm: local(paths.wasm) };
  }
}

let loading: Promise<AutomaticSpeechRecognitionPipeline> | undefined;

async function hasWebGPU() {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

function load() {
  loading ??= (async () => {
    const started = performance.now();
    const files = new Map<string, { loaded: number; total: number }>();
    const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== "progress" || !p.file || !p.total) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
      let loaded = 0, total = 0;
      for (const f of files.values()) { loaded += f.loaded; total += f.total; }
      post({ type: "progress", loaded, total });
    };
    const make = (device: "webgpu" | "wasm") =>
      pipeline("automatic-speech-recognition", VOICE_MODEL, { device, dtype: VOICE_DTYPES[device], progress_callback }) as Promise<AutomaticSpeechRecognitionPipeline>;
    let device: "webgpu" | "wasm" = (await hasWebGPU()) ? "webgpu" : "wasm";
    let asr: AutomaticSpeechRecognitionPipeline;
    try {
      asr = await make(device);
    } catch (e) {
      if (device !== "webgpu") throw e;
      device = "wasm";
      files.clear();
      asr = await make(device);
    }
    // Warm up once so the first real transcription isn't slowed by shader/kernel compilation.
    await asr(new Float32Array(16_000));
    post({ type: "ready", device, ms: Math.round(performance.now() - started) });
    return asr;
  })();
  loading.catch(() => { loading = undefined; });
  return loading;
}

self.onmessage = async (e: MessageEvent<WorkerIn>) => {
  const msg = e.data;
  try {
    if (msg.type === "load") { await load(); return; }
    if (msg.type === "transcribe") {
      const asr = await load();
      const started = performance.now();
      const out = await asr(msg.audio);
      const text = (Array.isArray(out) ? out.map((o) => o.text).join(" ") : out.text).trim();
      post({ type: "result", id: msg.id, text, ms: Math.round(performance.now() - started) });
    }
  } catch (err) {
    post({ type: "error", ...(msg.type === "transcribe" ? { id: msg.id } : {}), message: (err as Error)?.message ?? String(err) });
  }
};
