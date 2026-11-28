// Response metrics for one of your chats: per turn, how long it took and what its model calls cost.
import { NextResponse } from "next/server";
import { sessionUser } from "@/lib/auth";
import { metricsStore } from "@/lib/metrics/turn";
import { airlockStore } from "@/lib/airlock/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function GET(request: Request) {
  const user = sessionUser(request);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const threadId = new URL(request.url).searchParams.get("threadId") ?? "";
  if (!THREAD_ID.test(threadId)) return NextResponse.json({ turns: [] });
  // Each turn's Airlock badge rides along with its metrics.
  const badges = new Map(airlockStore().list(user.id, threadId).map((a) => [a.turn, a]));
  const turns = metricsStore().list(user.id, threadId).map((m) => ({ ...m, ...(badges.has(m.turn) ? { airlock: badges.get(m.turn) } : {}) }));
  return NextResponse.json({ turns }, { headers: { "Cache-Control": "private, no-store" } });
}
