// Raw attachment bytes. Cloudflare R2 (S3-compatible, private bucket) when R2_* env vars are set,
// otherwise a folder next to the SQLite database (the Railway volume in production, .data/ in dev).
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { AwsClient } from "aws4fetch";

export interface BlobStore {
  readonly kind: "local" | "r2";
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Keys are built by us from ids (owner/thread/file); still refuse anything that could escape the folder. */
export function safeKey(key: string): string {
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(key) || key.split("/").some((p) => p === "." || p === "..")) {
    throw new Error("bad blob key");
  }
  return key;
}

export class LocalBlobStore implements BlobStore {
  readonly kind = "local";
  constructor(private root: string) {}
  private path(key: string) {
    const p = resolve(this.root, safeKey(key));
    if (!p.startsWith(resolve(this.root) + sep)) throw new Error("bad blob key");
    return p;
  }
  async put(key: string, bytes: Uint8Array) {
    const p = this.path(key);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, bytes);
  }
  async get(key: string) {
    try { return new Uint8Array(readFileSync(this.path(key))); } catch { return null; }
  }
  async delete(key: string) {
    rmSync(this.path(key), { force: true });
  }
}

export type R2Config = { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string; endpoint?: string };

export function r2ConfigFromEnv(env: Record<string, string | undefined> = process.env): R2Config | null {
  const accountId = env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = env.R2_BUCKET?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket, endpoint: env.R2_ENDPOINT?.trim() || undefined };
}

export type HttpSend = (url: string, req: { method: string; headers: Record<string, string>; body?: Uint8Array }) => Promise<Response>;

/** A plain Node HTTP(S) request with a fixed-length body, so the length is always sent. 20 s timeout. */
export const nodeSend: HttpSend = (url, { method, headers, body }) =>
  new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === "http:" ? httpRequest : httpsRequest)(u, { method, headers, timeout: 20_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve(new Response(res.statusCode === 204 || res.statusCode === 304 ? null : Buffer.concat(chunks), { status: res.statusCode ?? 500 })));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("R2 request timed out")));
    req.on("error", reject);
    req.end(body ? Buffer.from(body.buffer, body.byteOffset, body.byteLength) : undefined);
  });

export class R2BlobStore implements BlobStore {
  readonly kind = "r2";
  private client: AwsClient;
  private base: string;
  constructor(cfg: R2Config, private sendImpl: HttpSend = nodeSend) {
    this.client = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, service: "s3", region: "auto" });
    const endpoint = (cfg.endpoint ?? `https://${cfg.accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, "");
    this.base = `${endpoint}/${encodeURIComponent(cfg.bucket)}`;
  }
  private url(key: string) {
    return `${this.base}/${safeKey(key).split("/").map(encodeURIComponent).join("/")}`;
  }
  /**
   * Signs the request with aws4fetch, then sends it with Node's own HTTP client and an explicit Content-Length.
   * Inside Next.js route handlers the global fetch (patched by Next) sent the PUT body chunked, and R2 rejects
   * chunked uploads with 411 Length Required. (Content-Length isn't part of the signature.)
   */
  private async send(method: string, key: string, init: { body?: Uint8Array; headers?: Record<string, string> } = {}) {
    const signed = await this.client.sign(this.url(key), { method, headers: init.headers, body: init.body as BodyInit | undefined });
    const headers: Record<string, string> = {};
    signed.headers.forEach((v, k) => { headers[k] = v; });
    if (init.body) headers["content-length"] = String(init.body.byteLength);
    return this.sendImpl(signed.url, { method, headers, body: init.body });
  }
  async put(key: string, bytes: Uint8Array, contentType: string) {
    const res = await this.send("PUT", key, { body: bytes, headers: { "content-type": contentType || "application/octet-stream" } });
    if (!res.ok) throw new Error(`R2 upload failed (HTTP ${res.status})`);
  }
  async get(key: string) {
    const res = await this.send("GET", key);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`R2 download failed (HTTP ${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  async delete(key: string) {
    const res = await this.send("DELETE", key);
    if (!res.ok && res.status !== 404) throw new Error(`R2 delete failed (HTTP ${res.status})`);
  }
}

/**
 * New files go to R2; reads fall back to the local folder, so files uploaded before R2 was configured
 * (kept on the volume) still download. Nothing is migrated: the volume copy stays where it is.
 */
export class FallbackBlobStore implements BlobStore {
  readonly kind = "r2";
  constructor(private primary: BlobStore, private fallback: BlobStore) {}
  put(key: string, bytes: Uint8Array, contentType: string) {
    return this.primary.put(key, bytes, contentType);
  }
  async get(key: string) {
    return (await this.primary.get(key)) ?? this.fallback.get(key);
  }
  async delete(key: string) {
    await Promise.all([this.primary.delete(key), this.fallback.delete(key)]);
  }
}

export function createBlobStore(localRoot: string, env: Record<string, string | undefined> = process.env): BlobStore {
  const r2 = r2ConfigFromEnv(env);
  const local = new LocalBlobStore(localRoot);
  return r2 ? new FallbackBlobStore(new R2BlobStore(r2), local) : local;
}

/** Writes, reads back and deletes a small object. Used once at startup to show in the logs whether R2 works. */
export async function probeBlobStore(store: BlobStore): Promise<void> {
  const key = `_probe/${Date.now()}`;
  const body = new TextEncoder().encode("cogito storage check");
  await store.put(key, body, "text/plain");
  const back = await store.get(key);
  await store.delete(key);
  if (!back || new TextDecoder().decode(back) !== "cogito storage check") throw new Error("read-back mismatch");
}

export const blobDir = (dbDir: string) => join(dbDir, "uploads");
