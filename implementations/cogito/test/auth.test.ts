import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  authConfig, clientIp, createDeviceToken, createSessionToken, DEVICE_COOKIE, loginIdentity, passwordMatches, RateLimiter, SESSION_COOKIE,
  SESSION_TTL_MS, sessionUser, verifyDeviceToken, verifySessionToken,
} from "../lib/auth";
import { POST as logout } from "../app/api/logout/route";
import { proxy } from "../proxy";
import { POST as login } from "../app/api/login/route";

const SECRET = "s".repeat(48);
const PASSWORD = "correct horse battery staple";

function withEnv(env: Record<string, string | undefined>, fn: () => unknown): Promise<void> {
  const saved = { APP_PASSWORD: process.env.APP_PASSWORD, SESSION_SECRET: process.env.SESSION_SECRET };
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  return Promise.resolve(fn()).then(() => undefined).finally(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
}
const configured = (fn: () => unknown): Promise<void> => withEnv({ APP_PASSWORD: PASSWORD, SESSION_SECRET: SECRET }, fn);
const req = (path: string, init: { cookie?: string; device?: string; method?: string; headers?: Record<string, string>; body?: BodyInit } = {}) => {
  const cookies = [init.cookie && `${SESSION_COOKIE}=${init.cookie}`, init.device && `${DEVICE_COOKIE}=${init.device}`].filter(Boolean).join("; ");
  return new NextRequest(`https://app.test${path}`, {
    method: init.method ?? "GET",
    body: init.body,
    headers: { ...(cookies ? { cookie: cookies } : {}), ...init.headers },
  });
};

test("authConfig fails closed", () => {
  assert.equal(authConfig({}), null);
  assert.equal(authConfig({ APP_PASSWORD: "x" }), null);
  assert.equal(authConfig({ APP_PASSWORD: "x", SESSION_SECRET: "short" }), null);
  assert.deepEqual(authConfig({ APP_PASSWORD: "x", SESSION_SECRET: SECRET }), { password: "x", secret: SECRET });
});

test("passwordMatches", () => {
  assert.equal(passwordMatches(PASSWORD, PASSWORD), true);
  assert.equal(passwordMatches("wrong", PASSWORD), false);
  assert.equal(passwordMatches("", PASSWORD), false);
});

test("session tokens: valid, tampered, wrong secret, expired", () => {
  const now = 1_000_000;
  const t = createSessionToken(SECRET, now);
  assert.ok(verifySessionToken(t, SECRET, now + 1000));
  assert.equal(verifySessionToken(t, "x".repeat(48), now), null);
  assert.equal(verifySessionToken(t, SECRET, now + SESSION_TTL_MS + 1), null);
  const [p, s] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ sid: "a", exp: now * 10 })).toString("base64url");
  assert.equal(verifySessionToken(`${forged}.${s}`, SECRET, now), null);
  assert.equal(verifySessionToken(`${p}.${s.slice(0, -2)}xx`, SECRET, now), null);
  assert.equal(verifySessionToken(`${p}.${s}.x`, SECRET, now), null);
  assert.equal(verifySessionToken(undefined, SECRET, now), null);
});

test("clientIp uses right-most X-Forwarded-For entry", () => {
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3" })), "3.3.3.3");
  assert.equal(clientIp(new Headers({ "x-real-ip": "4.4.4.4" })), "4.4.4.4");
  assert.equal(clientIp(new Headers()), "unknown");
});

test("RateLimiter: blocked after 5 hits, per key, resets after the window", () => {
  const rl = new RateLimiter(5, 1000);
  for (let i = 0; i < 5; i++) { assert.equal(rl.blocked("ip", 0).blocked, false); rl.hit("ip", 0); }
  assert.equal(rl.blocked("ip", 0).blocked, true);
  assert.equal(rl.blocked("ip", 0).retryAfterSec, 1);
  assert.equal(rl.blocked("other", 0).blocked, false);
  assert.equal(rl.blocked("ip", 1001).blocked, false);
});

test("proxy: unconfigured -> 503 everywhere, including login", () =>
  withEnv({ APP_PASSWORD: undefined, SESSION_SECRET: undefined }, () => {
    for (const p of ["/", "/login", "/api/login", "/api/copilotkit/info"]) assert.equal(proxy(req(p)).status, 503, p);
  }));

test("proxy: no cookie -> page redirects to /login, API returns 401", () =>
  configured(() => {
    const r = proxy(req("/"));
    assert.equal(r.status, 307);
    assert.equal(new URL(r.headers.get("location")!).pathname, "/login");
    assert.equal(proxy(req("/api/copilotkit/agent/assistant/run", { method: "POST" })).status, 401);
    assert.equal(proxy(req("/api/copilotkit/info")).status, 401);
    assert.equal(proxy(req("/api/copilotkit/info", { cookie: "garbage.sig" })).status, 401);
  }));

test("proxy: login page and login POST are public; valid cookie passes", () =>
  configured(() => {
    assert.equal(proxy(req("/login")).headers.get("x-middleware-next"), "1");
    assert.equal(proxy(req("/api/login", { method: "POST" })).headers.get("x-middleware-next"), "1");
    const cookie = createSessionToken(SECRET);
    assert.equal(proxy(req("/", { cookie })).headers.get("x-middleware-next"), "1");
    assert.equal(proxy(req("/api/copilotkit/info", { cookie })).headers.get("x-middleware-next"), "1");
  }));

const form = (password: string) => { const f = new FormData(); f.set("password", password); return f; };

test("login route: wrong password, right password sets secure cookie, rate limit", () =>
  configured(async () => {
    const ip = { "x-forwarded-for": "9.9.9.9, 10.0.0.1" };
    const bad = await login(req("/api/login", { method: "POST", headers: ip, body: form("nope") }));
    assert.equal(bad.status, 303);
    assert.match(bad.headers.get("location")!, /error=invalid/);
    assert.equal(bad.cookies.get(SESSION_COOKIE), undefined);

    const ok = await login(req("/api/login", { method: "POST", headers: ip, body: form(PASSWORD) }));
    assert.equal(ok.headers.get("location"), "/"); // relative, so it survives the proxy's internal host
    const setCookie = ok.headers.get("set-cookie")!;
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=lax/i);
    assert.ok(verifySessionToken(ok.cookies.get(SESSION_COOKIE)!.value, SECRET));

    // Successful logins don't count; 4 more failures (5 total) trip the limit, then even the right password is refused.
    for (let i = 0; i < 4; i++) await login(req("/api/login", { method: "POST", headers: ip, body: form("nope") }));
    const limited = await login(req("/api/login", { method: "POST", headers: ip, body: form(PASSWORD) }));
    assert.match(limited.headers.get("location")!, /error=rate/);
    assert.equal(limited.cookies.get(SESSION_COOKIE), undefined);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  }));

test("device tokens: valid, tampered, and never interchangeable with a session token", () => {
  const did = "0b7e2a3c-1d4f-4a5b-8c9d-0e1f2a3b4c5d";
  const t = createDeviceToken(SECRET, did);
  assert.equal(verifyDeviceToken(t, SECRET), did);
  assert.equal(verifyDeviceToken(t, "x".repeat(48)), null);
  const [, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ did: "11111111-1111-4111-8111-111111111111" })).toString("base64url");
  assert.equal(verifyDeviceToken(`${forged}.${sig}`, SECRET), null);
  // A session token is not a device token and the other way round.
  assert.equal(verifyDeviceToken(createSessionToken(SECRET, Date.now(), did), SECRET), null);
  assert.equal(verifySessionToken(t, SECRET), null);
});

test("loginIdentity: device cookie, else an earlier (even expired) session on this browser, else new", () => {
  const did = "0b7e2a3c-1d4f-4a5b-8c9d-0e1f2a3b4c5d";
  const old = "22222222-2222-4222-8222-222222222222";
  const expired = createSessionToken(SECRET, 0, old);
  assert.equal(loginIdentity(`${DEVICE_COOKIE}=${createDeviceToken(SECRET, did)}; ${SESSION_COOKIE}=${expired}`, SECRET), did);
  assert.equal(loginIdentity(`${SESSION_COOKIE}=${expired}`, SECRET), old);
  assert.equal(loginIdentity(`${SESSION_COOKIE}=${createSessionToken("x".repeat(48), 0, old)}`, SECRET) === old, false);
  const a = loginIdentity(null, SECRET);
  assert.match(a, /^[0-9a-f-]{36}$/);
  assert.notEqual(loginIdentity(null, SECRET), a);
});

test("logging in again on the same browser keeps the same identity; logout keeps the device cookie", () =>
  configured(async () => {
    const ip = { "x-forwarded-for": "192.0.2.77" };
    const first = await login(req("/api/login", { method: "POST", headers: ip, body: form(PASSWORD) }));
    const device = first.cookies.get(DEVICE_COOKIE)!.value;
    const session1 = first.cookies.get(SESSION_COOKIE)!.value;
    assert.match(first.headers.getSetCookie().find((c) => c.startsWith(`${DEVICE_COOKIE}=`))!, /Max-Age=34560000/);
    const id1 = sessionUser(req("/", { cookie: session1 }))!.id;

    const out = logout();
    assert.equal(out.cookies.get(SESSION_COOKIE)!.value, "");
    assert.equal(out.cookies.get(DEVICE_COOKIE), undefined, "logout leaves the device cookie alone");

    const second = await login(req("/api/login", { method: "POST", headers: ip, device, body: form(PASSWORD) }));
    const id2 = sessionUser(req("/", { cookie: second.cookies.get(SESSION_COOKIE)!.value }))!.id;
    assert.equal(id2, id1);

    // Another browser (no device cookie) still gets its own identity.
    const other = await login(req("/api/login", { method: "POST", headers: ip, body: form(PASSWORD) }));
    assert.notEqual(sessionUser(req("/", { cookie: other.cookies.get(SESSION_COOKIE)!.value }))!.id, id1);
  }));

test("proxy pins a browser that has a session but no device cookie to that session's identity", () =>
  configured(() => {
    const sid = "33333333-3333-4333-8333-333333333333";
    const cookie = createSessionToken(SECRET, Date.now(), sid);
    const res = proxy(req("/", { cookie }));
    assert.equal(res.headers.get("x-middleware-next"), "1");
    assert.equal(verifyDeviceToken(res.cookies.get(DEVICE_COOKIE)!.value, SECRET), sid);
    // Already pinned: nothing set.
    const again = proxy(req("/", { cookie, device: createDeviceToken(SECRET, sid) }));
    assert.equal(again.cookies.get(DEVICE_COOKIE), undefined);
  }));

test("login route: global backstop trips when failures come from rotating IPs", () =>
  configured(async () => {
    // Fresh module state is shared with the test above; use many distinct IPs.
    let last: Response | undefined;
    for (let i = 0; i < 40; i++) {
      last = await login(req("/api/login", { method: "POST", headers: { "x-forwarded-for": `198.51.100.${i}` }, body: form("nope") }));
    }
    assert.match(last!.headers.get("location")!, /error=rate/);
    const fresh = await login(req("/api/login", { method: "POST", headers: { "x-forwarded-for": "203.0.113.9" }, body: form(PASSWORD) }));
    assert.match(fresh.headers.get("location")!, /error=rate/);
  }));
