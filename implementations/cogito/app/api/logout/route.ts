import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";

// Ends the session only. The device cookie stays, so logging in again on this browser returns to the same chats.
export function POST() {
  const res = new NextResponse(null, { status: 303, headers: { Location: "/login" } });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}
