// Binds run_code outputs to this server: the tool result carries an HMAC (keyed with SESSION_SECRET) over the
// rest of the result, and /api/validate only checks answers whose outputs all carry a valid one. A client can
// still send any question/answer text, but it can't invent tool outputs and get them marked "Verified".
import { createHmac, timingSafeEqual } from "node:crypto";

const LABEL = "codemode-run-output:v1:";
const mac = (body: string, secret: string) => createHmac("sha256", secret).update(LABEL + body).digest("base64url");

export function signingSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  const s = env.SESSION_SECRET;
  return s && s.length >= 32 ? s : undefined;
}

/** Adds `sig` to a run result. The signed body is JSON.stringify of the result without `sig`. */
export function signOutput<T extends object>(result: T, secret: string | undefined = signingSecret()): T & { sig?: string } {
  if (!secret) return result;
  const { sig: _drop, ...rest } = result as T & { sig?: unknown };
  return { ...rest, sig: mac(JSON.stringify(rest), secret) } as T & { sig: string };
}

/** True if `output` (the tool message text the client saw) is a signed run result from this server. */
export function verifyOutput(output: unknown, secret: string): boolean {
  if (typeof output !== "string") return false;
  let parsed: unknown;
  try { parsed = JSON.parse(output); } catch { return false; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const { sig, ...rest } = parsed as { sig?: unknown };
  if (typeof sig !== "string") return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(JSON.stringify(rest), secret));
  return a.length === b.length && timingSafeEqual(a, b);
}
