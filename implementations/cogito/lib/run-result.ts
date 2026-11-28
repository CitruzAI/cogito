// The run_code result as the chat receives it. Isomorphic: the client renders it in RunCell.
// A tool that threw (rather than returning) reaches the client as some other shape, e.g. { error } or a bare
// string; normalise it so the UI never reads fields that aren't there.
export type WebSource = { title: string; url: string; published?: string };
export type ShownRunResult = { ok: boolean; result?: unknown; error?: string; logs: string[]; durationMs: number; charts?: unknown[]; pdfs?: unknown[]; sources?: WebSource[] };

export function normalizeRunResult(raw: unknown): ShownRunResult | undefined {
  if (raw == null || raw === "") return undefined;
  let v: unknown = raw;
  if (typeof raw === "string") {
    try { v = JSON.parse(raw); } catch { return { ok: false, error: raw, logs: [], durationMs: 0 }; }
  }
  if (!v || typeof v !== "object") return { ok: false, error: String(v), logs: [], durationMs: 0 };
  const o = v as Record<string, unknown>;
  const arr = <T>(x: unknown) => (Array.isArray(x) ? (x as T[]) : undefined);
  const ok = o.ok === true;
  const error = typeof o.error === "string" ? o.error : o.error && typeof o.error === "object" && typeof (o.error as { message?: unknown }).message === "string"
    ? (o.error as { message: string }).message : typeof o.message === "string" ? o.message : ok ? undefined : "The code tool failed.";
  return {
    ok, ...(ok ? { result: o.result } : {}), ...(error !== undefined && !ok ? { error } : {}),
    logs: (arr<unknown>(o.logs) ?? []).map(String),
    durationMs: typeof o.durationMs === "number" ? o.durationMs : 0,
    ...(arr(o.charts) ? { charts: arr(o.charts) } : {}),
    ...(arr(o.pdfs) ? { pdfs: arr(o.pdfs) } : {}),
    ...(arr<WebSource>(o.sources) ? { sources: arr<WebSource>(o.sources) } : {}),
  };
}
