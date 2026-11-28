// Health of the guard layers, behind the session cookie like every /api route (see proxy.ts).
// GET -> { scopeCheck: { enabled, status, failOpenToday, consecutiveFailOpens, lastFailOpenAt, lastReason } }
// status is "down" once the last few scope checks all failed open, "degraded" if any did today.
import { NextResponse } from "next/server";
import { classifierConfigFromEnv } from "@/lib/guardrails/classifier";
import { scopeHealth } from "@/lib/guardrails/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  const cfg = classifierConfigFromEnv();
  return NextResponse.json({ scopeCheck: scopeHealth.snapshot(cfg.enabled && !!cfg.apiKey) }, { headers: { "Cache-Control": "no-store" } });
}
