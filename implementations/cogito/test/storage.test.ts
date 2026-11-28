import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionToken, readCookie, SESSION_COOKIE, sessionUser } from "../lib/auth";

// lib/storage opens its database on import, so point it at a temp file before the first import.
const dir = mkdtempSync(join(tmpdir(), "cogito-db-"));
process.env.DATABASE_URL = `file:${join(dir, "nested", "cogito.db")}`;
const { databaseFile, databaseUrl, DEV_DATABASE_URL, PROD_DATABASE_URL, memory } = await import("../lib/storage");
const { assistant } = await import("../lib/agent");

test("databaseUrl: env var wins, prod defaults to the volume, dev to a local file, build is in memory", () => {
  assert.equal(databaseUrl({ DATABASE_URL: "file:/x/y.db", NODE_ENV: "production" }), "file:/x/y.db");
  assert.equal(databaseUrl({ NODE_ENV: "production" }), PROD_DATABASE_URL);
  assert.equal(PROD_DATABASE_URL, "file:/data/cogito.db");
  assert.equal(databaseUrl({ NODE_ENV: "development" }), DEV_DATABASE_URL);
  assert.equal(databaseUrl({ DATABASE_URL: "  ", NODE_ENV: "test" }), DEV_DATABASE_URL);
  assert.equal(databaseUrl({ NEXT_PHASE: "phase-production-build", DATABASE_URL: "file:/data/cogito.db" }), "file::memory:");
});

test("databaseFile only for local files", () => {
  assert.equal(databaseFile("file:/data/cogito.db"), "/data/cogito.db");
  assert.equal(databaseFile("file::memory:"), null);
  assert.equal(databaseFile("libsql://db.example.turso.io"), null);
});

test("agent memory persists a thread to the SQLite file", async () => {
  assert.ok(await assistant.getMemory(), "agent has memory");
  await memory.saveThread({ thread: { id: "t1", resourceId: "session-a", title: "x", createdAt: new Date(), updatedAt: new Date() } });
  const thread = await memory.getThreadById({ threadId: "t1" });
  assert.equal(thread?.resourceId, "session-a");
  assert.ok(existsSync(join(dir, "nested", "cogito.db")), "database file created in the configured folder");
});

test("sessionUser reads the signed session cookie", () => {
  const cfg = { password: "p", secret: "s".repeat(48) };
  const token = createSessionToken(cfg.secret);
  const withCookie = (c?: string) => new Request("https://app.test/api/copilotkit/threads", { headers: c ? { cookie: c } : {} });
  const user = sessionUser(withCookie(`a=1; ${SESSION_COOKIE}=${token}; b=2`), cfg);
  assert.match(user?.id ?? "", /^session-[0-9a-f-]{36}$/);
  assert.equal(sessionUser(withCookie(), cfg), null);
  assert.equal(sessionUser(withCookie(`${SESSION_COOKIE}=${token}x`), cfg), null);
  assert.equal(sessionUser(withCookie(`${SESSION_COOKIE}=${token}`), null), null);
  assert.equal(readCookie("a=1;b=2", "b"), "2");
});
