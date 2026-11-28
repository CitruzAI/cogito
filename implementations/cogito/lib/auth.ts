// Shared-password auth: signed session cookies + in-memory rate limiting.
// Pure functions (no Next imports) so they are easy to unit-test.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "cm_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Long-lived signed cookie that pins this browser to one chat identity. It outlives the session and survives
 * logout, so logging in again on the same browser returns to the same chats and files. 400 days is the most
 * browsers keep a cookie.
 */
export const DEVICE_COOKIE = "cm_device";
export const DEVICE_TTL_MS = 400 * 24 * 60 * 60 * 1000;

export type AuthConfig = { password: string; secret: string };

/** Fail closed: both env vars must be set (and the secret long enough), otherwise null. */
export function authConfig(env: Record<string, string | undefined> = process.env): AuthConfig | null {
  const password = env.APP_PASSWORD;
  const secret = env.SESSION_SECRET;
  if (!password || !secret || secret.length < 32) return null;
  return { password, secret };
}

/** Constant-time compare. Hashing first gives equal-length buffers regardless of input length. */
export function passwordMatches(input: string, expected: string): boolean {
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const sign = (data: string, secret: string) => createHmac("sha256", secret).update(data).digest("base64url");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The session carries the identity id (sid). A fresh one unless the caller passes the device's id. */
export function createSessionToken(secret: string, now = Date.now(), sid: string = randomUUID()): string {
  const payload = Buffer.from(JSON.stringify({ sid, exp: now + SESSION_TTL_MS })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

/** Signed payload of a token, or null. `domain` keeps session and device tokens from standing in for each other. */
function signedPayload(token: string | undefined, secret: string, domain = ""): Record<string, unknown> | null {
  if (!token) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = Buffer.from(sign(domain + payload, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function verifySessionToken(token: string | undefined, secret: string, now = Date.now()): { sid: string; exp: number } | null {
  const data = signedPayload(token, secret);
  if (!data || typeof data.sid !== "string" || typeof data.exp !== "number" || data.exp <= now) return null;
  return { sid: data.sid, exp: data.exp };
}

const DEVICE_DOMAIN = "device:";

export function createDeviceToken(secret: string, did: string): string {
  const payload = Buffer.from(JSON.stringify({ did })).toString("base64url");
  return `${payload}.${sign(DEVICE_DOMAIN + payload, secret)}`;
}

export function verifyDeviceToken(token: string | undefined, secret: string): string | null {
  const data = signedPayload(token, secret, DEVICE_DOMAIN);
  return data && typeof data.did === "string" && UUID_RE.test(data.did) ? data.did : null;
}

/**
 * Which identity a login on this browser gets: the device cookie's id; else the id of an earlier session on this
 * browser, even an expired one (so people who logged in before device cookies existed keep their chats); else new.
 */
export function loginIdentity(cookieHeader: string | null, secret: string): string {
  const device = verifyDeviceToken(readCookie(cookieHeader, DEVICE_COOKIE), secret);
  if (device) return device;
  const earlier = signedPayload(readCookie(cookieHeader, SESSION_COOKIE), secret);
  if (earlier && typeof earlier.sid === "string" && UUID_RE.test(earlier.sid)) return earlier.sid;
  return randomUUID();
}

/** Cookie options shared by the login route and the proxy. */
export const deviceCookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: DEVICE_TTL_MS / 1000 };

/** Behind Railway's proxy the right-most X-Forwarded-For entry is the one the edge appended. */
export function clientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  const last = xff?.split(",").map((s) => s.trim()).filter(Boolean).at(-1);
  return last || headers.get("x-real-ip")?.trim() || "unknown";
}

/** Fixed-window in-memory limiter. Fine for a single instance. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private limit: number, private windowMs: number) {}

  private window(key: string, now: number) {
    const w = this.hits.get(key);
    return w && w.resetAt > now ? w : undefined;
  }

  /** Is this key over the limit right now? Does not count as a hit. */
  blocked(key: string, now = Date.now()): { blocked: boolean; retryAfterSec: number } {
    const w = this.window(key, now);
    return { blocked: !!w && w.count >= this.limit, retryAfterSec: w ? Math.ceil((w.resetAt - now) / 1000) : 0 };
  }

  /** Record one hit (e.g. a failed login). */
  hit(key: string, now = Date.now()) {
    let w = this.window(key, now);
    if (!w) {
      w = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, w);
    }
    w.count++;
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

/** Read a cookie from a raw Cookie header (route handlers get a plain Request, not a NextRequest). */
export function readCookie(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * Who is calling, from the signed session cookie. The session id is the browser's identity (see loginIdentity),
 * so it serves as the user id for CopilotKit thread ownership, Mastra memory and attachments, and stays the same
 * across logins on one browser. null when the cookie is missing or invalid.
 */
export function sessionUser(request: Request, cfg: AuthConfig | null = authConfig()): { id: string; name: string } | null {
  if (!cfg) return null;
  const session = verifySessionToken(readCookie(request.headers.get("cookie"), SESSION_COOKIE), cfg.secret);
  return session ? { id: `session-${session.sid}`, name: "Cogito user" } : null;
}
