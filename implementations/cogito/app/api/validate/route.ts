// Answer validation endpoint (behind the session cookie like every /api route, see proxy.ts).
// GET  -> { enabled, mode } so the UI knows whether to show badges at all.
// POST -> Validation for one answer. Never throws to the client: problems come back as "not_checked".
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { SpendCap } from "@/lib/validation/cap";
import { appCounters, SqliteCache } from "@/lib/durable";
import { appDb } from "@/lib/appdb";
import { configFromEnv, validateAnswer, type Validation } from "@/lib/validation/validator";
import { signingSecret, verifyOutput } from "@/lib/validation/sign";
import { parsePartialNote, parseRefusal } from "@/lib/scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 256_000;
const Body = z.object({
  question: z.string().max(4_000).optional(),
  answer: z.string().min(1).max(20_000),
  outputs: z.array(z.unknown()).min(1).max(12),
});

const cfg = configFromEnv();
// Both live in the SQLite app database, so a redeploy neither resets the day's spend nor re-bills cached checks.
const cap = new SpendCap(cfg.dailyUsd, undefined, appCounters());
// Same answer + outputs -> same result; avoids paying twice when the chat re-renders, remounts or is reopened later.
const cache = new SqliteCache<Validation>(appDb, "validation_cache", 500);

export function GET() {
  return NextResponse.json({ enabled: cfg.enabled && !!cfg.apiKey, mode: cfg.mode });
}

export async function POST(req: Request) {
  const t0 = performance.now();
  const text = await req.text();
  if (text.length > MAX_BODY) return NextResponse.json({ status: "not_checked", reason: "error" } satisfies Validation, { status: 413 });
  let parsed;
  try { parsed = Body.safeParse(JSON.parse(text)); } catch { parsed = undefined; }
  if (!parsed?.success) return NextResponse.json({ error: "bad request" }, { status: 400 });

  const key = createHash("sha256").update(text).digest("hex");
  const hit = cache.get(key);
  // Replays keep the original durationMs and say they were cached, so the UI never shows a fake 0 ms.
  if (hit) return NextResponse.json({ ...hit, cached: true } satisfies Validation);

  // Never fact-check a refusal or a decline note, whatever the client sends.
  const { answer, outputs, question } = parsed.data;
  if (parseRefusal(answer) || parsePartialNote(answer)) return NextResponse.json({ status: "not_checked", reason: "refusal" } satisfies Validation);
  // Outputs must be run_code results signed by this server (lib/validation/sign.ts), so forged data can't be "Verified".
  const secret = signingSecret();
  if (secret && !outputs.every((o) => verifyOutput(o, secret))) {
    return NextResponse.json({ status: "not_checked", reason: "unverified_outputs" } satisfies Validation, { status: 422 });
  }
  const unsigned = outputs.map((o) => {
    if (typeof o !== "string") return o;
    try { const { sig: _s, ...rest } = JSON.parse(o); return JSON.stringify(rest); } catch { return o; }
  });

  const raw = await validateAnswer({ question, answer, outputs: unsigned }, cfg, { fetch, cap });
  // The badge shows the whole server-side time of this route; the decisions call alone stays in upstreamMs.
  const result: Validation = raw.durationMs == null ? raw : { ...raw, upstreamMs: raw.durationMs, durationMs: Math.round(performance.now() - t0) };
  if (result.status !== "not_checked" || result.reason === "disabled") {
    cache.set(key, result);
  }
  return NextResponse.json(result);
}
