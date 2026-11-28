import { NextResponse, type NextRequest } from "next/server";
import {
  authConfig, clientIp, createDeviceToken, createSessionToken, DEVICE_COOKIE, deviceCookieOptions, loginIdentity, passwordMatches,
  RateLimiter, SESSION_COOKIE, SESSION_TTL_MS,
} from "@/lib/auth";

export const runtime = "nodejs";

const WINDOW_MS = 10 * 60 * 1000;
const perIp = new RateLimiter(5, WINDOW_MS); // 5 failed attempts / 10 min / IP; then all attempts from it are refused
// Backstop for attackers rotating IPs: after 30 failures from anyone in 10 min, refuse all logins until the window ends.
const global = new RateLimiter(30, WINDOW_MS);

// Relative Location: behind Railway's proxy req.nextUrl carries the internal host (localhost:8080).
const redirect = (location: string) => new NextResponse(null, { status: 303, headers: { Location: location } });

const back = (error: string) => redirect(`/login?error=${error}`);

export async function POST(req: NextRequest) {
  const cfg = authConfig();
  if (!cfg) return new NextResponse("Service not configured", { status: 503 });

  const ip = clientIp(req.headers);
  const ipState = perIp.blocked(ip);
  const globalState = global.blocked("*");
  if (ipState.blocked || globalState.blocked) {
    const res = back("rate");
    res.headers.set("Retry-After", String(Math.max(ipState.retryAfterSec, globalState.retryAfterSec)));
    return res;
  }

  const form = await req.formData().catch(() => null);
  const password = form?.get("password");
  if (typeof password !== "string" || !passwordMatches(password, cfg.password)) {
    perIp.hit(ip);
    global.hit("*");
    return back("invalid");
  }

  // Same browser, same identity: earlier chats and files stay visible after logging in again.
  const sid = loginIdentity(req.headers.get("cookie"), cfg.secret);
  const res = redirect("/");
  res.cookies.set(DEVICE_COOKIE, createDeviceToken(cfg.secret, sid), deviceCookieOptions);
  res.cookies.set(SESSION_COOKIE, createSessionToken(cfg.secret, Date.now(), sid), {
    httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_TTL_MS / 1000,
  });
  return res;
}
