// Your past chats (this browser's identity), newest first, for the Chats list in the side panel.
import { NextResponse } from "next/server";
import { sessionUser } from "@/lib/auth";
import { listChats } from "@/lib/threads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const user = sessionUser(request);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ chats: listChats(user.id) }, { headers: { "Cache-Control": "private, no-store" } });
}
