// Persistent storage for Mastra (threads, messages, traces) in one SQLite file via libSQL.
// Production keeps the file on the Railway volume mounted at /data, so it survives redeploys and restarts.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";

/** Production default: the Railway volume. Override with DATABASE_URL. */
export const PROD_DATABASE_URL = "file:/data/cogito.db";
/** Dev/test default: a git-ignored file in the repo. */
export const DEV_DATABASE_URL = "file:.data/cogito.db";

type Env = Record<string, string | undefined>;

/**
 * Where the SQLite file lives. `next build` imports every route module, and the volume is not mounted
 * at build time, so the build phase gets a throwaway in-memory database instead of touching /data.
 */
export function databaseUrl(env: Env = process.env): string {
  if (env.NEXT_PHASE === "phase-production-build") return "file::memory:";
  if (env.DATABASE_URL?.trim()) return env.DATABASE_URL.trim();
  return env.NODE_ENV === "production" ? PROD_DATABASE_URL : DEV_DATABASE_URL;
}

/** For a local `file:` URL, the absolute path of the database file (null for memory or remote URLs). */
export function databaseFile(url: string): string | null {
  if (!url.startsWith("file:")) return null;
  const path = url.slice("file:".length).split("?")[0];
  if (!path || path === ":memory:") return null;
  return resolve(path);
}

export function createStorage(env: Env = process.env): LibSQLStore {
  const url = databaseUrl(env);
  const file = databaseFile(url);
  // libSQL creates the file but not its folder (e.g. .data/ in dev).
  if (file) mkdirSync(dirname(file), { recursive: true });
  return new LibSQLStore({ id: "cogito-storage", url });
}

export const storage = createStorage();

/** Conversation memory: recent history of the current thread only (no semantic recall, no working memory). */
export const memory = new Memory({
  storage,
  options: {
    lastMessages: 40,
    semanticRecall: false,
    workingMemory: { enabled: false },
  },
});
