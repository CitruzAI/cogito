// One small SQLite file for the app's own tables (attachments, response metrics, generated PDFs, daily caps,
// the answer-check cache), next to the Mastra database.
// Opened lazily, so importing a module during `next build` touches no disk.
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { databaseFile, databaseUrl } from "./storage";

type Env = Record<string, string | undefined>;

/** APP_DB_PATH wins; otherwise next to the Mastra database; in memory during `next build` or for in-memory Mastra. */
export function appDbPath(env: Env = process.env): string {
  if (env.APP_DB_PATH?.trim()) return env.APP_DB_PATH.trim();
  const main = databaseFile(databaseUrl(env));
  return main ? join(dirname(main), "cogito-app.db") : ":memory:";
}

export function openAppDb(path: string): Database.Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (path !== ":memory:") db.pragma("journal_mode = WAL");
  return db;
}

let db: Database.Database | undefined;
export function appDb(): Database.Database {
  db ??= openAppDb(appDbPath());
  return db;
}

/** Folder for local attachment bytes when R2 isn't configured. */
export function localDataDir(env: Env = process.env): string {
  const p = appDbPath(env);
  return p === ":memory:" ? join(process.cwd(), ".data") : dirname(p);
}
