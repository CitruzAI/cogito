"use client";

// Mic → MediaRecorder → decode to 16 kHz mono → Moonshine in a Web Worker → text for the input box.
// The model starts downloading on the first tap, while you speak, so a first use mostly overlaps the wait.
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_RECORDING_SECONDS, SAMPLE_RATE } from "./config";
import type { WorkerIn, WorkerOut } from "./moonshine.worker";

export type VoiceState =
  | { phase: "idle" }
  | { phase: "recording"; seconds: number }
  | { phase: "transcribing" }
  | { phase: "error"; message: string };

export type ModelState = { status: "none" | "loading" | "ready"; loaded: number; total: number; device?: "webgpu" | "wasm" };

export function voiceSupported(): boolean {
  if (typeof window === "undefined") return false;
  return typeof Worker !== "undefined" && typeof MediaRecorder !== "undefined" && typeof WebAssembly !== "undefined"
    && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== "undefined";
}

/** Decode a recording and resample it to 16 kHz mono, the input Moonshine expects. */
async function toMono16k(blob: Blob): Promise<Float32Array> {
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (buf.numberOfChannels === 1) return buf.getChannelData(0).slice();
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buf.numberOfChannels;
    }
    return out;
  } finally {
    void ctx.close();
  }
}

function micError(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "Microphone access is blocked. Allow it in your browser's site settings to use voice input.";
  if (name === "NotFoundError") return "No microphone was found.";
  return "Couldn't start the microphone.";
}

export function useVoice(onText: (text: string) => void) {
  const [state, setState] = useState<VoiceState>({ phase: "idle" });
  const [model, setModel] = useState<ModelState>({ status: "none", loaded: 0, total: 0 });
  const worker = useRef<Worker | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const pending = useRef(new Map<number, (r: { text?: string; error?: string }) => void>());
  const nextId = useRef(1);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const getWorker = useCallback(() => {
    if (worker.current) return worker.current;
    const w = new Worker(new URL("./moonshine.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<WorkerOut>) => {
      const m = e.data;
      if (m.type === "progress") setModel((s) => (s.status === "ready" ? s : { status: "loading", loaded: m.loaded, total: m.total, device: s.device }));
      else if (m.type === "ready") {
        setModel((s) => ({ ...s, status: "ready", device: m.device }));
        console.info(`[voice] model ready on ${m.device} in ${m.ms} ms`);
      } else if (m.type === "result") {
        console.info(`[voice] transcribed in ${m.ms} ms`);
        pending.current.get(m.id)?.({ text: m.text });
        pending.current.delete(m.id);
      } else if (m.type === "error") {
        if (m.id !== undefined) { pending.current.get(m.id)?.({ error: m.message }); pending.current.delete(m.id); }
        else setModel({ status: "none", loaded: 0, total: 0 });
        console.warn("[voice]", m.message);
      }
    };
    worker.current = w;
    return w;
  }, []);

  const send = (msg: WorkerIn, transfer: Transferable[] = []) => getWorker().postMessage(msg, transfer);

  const stopTimer = () => { if (timer.current) clearInterval(timer.current); timer.current = null; };

  const stop = useCallback(() => {
    const r = recorder.current;
    if (r && r.state !== "inactive") r.stop();
  }, []);

  const start = useCallback(async () => {
    setModel((s) => (s.status === "none" ? { ...s, status: "loading" } : s));
    send({ type: "load" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setState({ phase: "error", message: micError(e) });
      return;
    }
    const r = new MediaRecorder(stream);
    recorder.current = r;
    chunks.current = [];
    r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    r.onstop = async () => {
      stopTimer();
      stream.getTracks().forEach((t) => t.stop());
      recorder.current = null;
      setState({ phase: "transcribing" });
      try {
        const audio = await toMono16k(new Blob(chunks.current, { type: r.mimeType }));
        if (audio.length < SAMPLE_RATE * 0.3) { setState({ phase: "idle" }); return; }
        const id = nextId.current++;
        const result = await new Promise<{ text?: string; error?: string }>((resolve) => {
          pending.current.set(id, resolve);
          send({ type: "transcribe", id, audio }, [audio.buffer]);
        });
        if (result.error) throw new Error(result.error);
        if (result.text) onTextRef.current(result.text);
        setState({ phase: "idle" });
      } catch {
        setState({ phase: "error", message: "Couldn't transcribe that. Please try again." });
      }
    };
    r.start();
    let seconds = 0;
    setState({ phase: "recording", seconds });
    timer.current = setInterval(() => {
      seconds++;
      if (seconds >= MAX_RECORDING_SECONDS) stop();
      else setState({ phase: "recording", seconds });
    }, 1000);
  }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = useCallback(() => {
    if (state.phase === "recording") stop();
    else if (state.phase === "idle" || state.phase === "error") void start();
  }, [state.phase, start, stop]);

  const dismiss = useCallback(() => setState((s) => (s.phase === "error" ? { phase: "idle" } : s)), []);

  useEffect(() => () => {
    stopTimer();
    recorder.current?.stream.getTracks().forEach((t) => t.stop());
    worker.current?.terminate();
  }, []);

  return { state, model, toggle, dismiss };
}
