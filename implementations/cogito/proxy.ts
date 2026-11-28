// Gate every route behind the session cookie. Fails closed when auth env vars are missing.
import { NextResponse, type NextRequest } from "next/server";
import { authConfig, createDeviceToken, DEVICE_COOKIE, deviceCookieOptions, SESSION_COOKIE, verifyDeviceToken, verifySessionToken } from "./lib/auth";

const PUBLIC_PATHS = new Set(["/login", "/api/login"]);

export function proxy(req: NextRequest) {
  const cfg = authConfig();
  if (!cfg) return new NextResponse("Service not configured", { status: 503 });

  const { pathname } = req.nextUrl;
  if (PUBLIC_PATHS.has(pathname)) return NextResponse.next();

  const session = verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value, cfg.secret);
  if (session) {
    const res = NextResponse.next();
    // Sessions from before device cookies: pin this browser to the session's identity before the session expires.
    if (!verifyDeviceToken(req.cookies.get(DEVICE_COOKIE)?.value, cfg.secret)) {
      res.cookies.set(DEVICE_COOKIE, createDeviceToken(cfg.secret, session.sid), deviceCookieOptions);
    }
    return res;
  }

  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  // Everything except Next's static build assets and the app icons (so the login page has its icon too).
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$|icon\\.svg$).*)"],
};
