// Small pieces of server state that must survive a restart or redeploy (daily caps, the answer-check cache),
// kept in the SQLite app database (cogito-app.db on the /data volume in production). Tables are created on first
// use, so importing a module during `next build` touches no disk. In-memory versions exist for tests.
import type Database from "better-sqlite3";
import { appDb } from "./appdb";

/** Calendar day in India (YYYY-MM-DD). Daily caps roll over at midnight Asia/Kolkata. */
export const dayKey = (now: Date) => now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Named counters per day (searches made, dollars spent). */
export interface DailyCounters {
  get(name: string, day: string): number;
  /** Add `delta` only if the total stays within `limit`. Returns whether it was added. */
  tryAdd(name: string, day: string, delta: number, limit: number): boolean;
  /** Add `delta` (may be negative); the total never drops below 0. */
  add(name: string, day: string, delta: number): void;
}

export function memoryCounters(): DailyCounters {
  const values = new Map<string, number>();
  const k = (name: string, day: string) => `${name}\u0000${day}`;
  const get = (name: string, day: string) => values.get(k(name, day)) ?? 0;
  return {
    get,
    tryAdd(name, day, delta, limit) {
      const v = get(name, day);
      if (v + delta > limit) return false;
      values.set(k(name, day), v + delta);
      return true;
    },
    add(name, day, delta) { values.set(k(name, day), Math.max(0, get(name, day) + delta)); },
  };
}

const KEEP_DAYS = 30;

export class SqliteCounters implements DailyCounters {
  private ready?: Database.Database;
  constructor(private open: () => Database.Database) {}

  private db(): Database.Database {
    if (!this.ready) {
      const db = this.open();
      db.exec("CREATE TABLE IF NOT EXISTS daily_counters (name TEXT NOT NULL, day TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (name, day))");
      // Old days are only history; keep a month for a look back.
      const cutoff = dayKey(new Date(Date.now() - KEEP_DAYS * 86_400_000));
      db.prepare("DELETE FROM daily_counters WHERE day < ?").run(cutoff);
      this.ready = db;
    }
    return this.ready;
  }

  get(name: string, day: string): number {
    const r = this.db().prepare("SELECT value FROM daily_counters WHERE name = ? AND day = ?").get(name, day) as { value: number } | undefined;
    return r?.value ?? 0;
  }

  tryAdd(name: string, day: string, delta: number, limit: number): boolean {
    const db = this.db();
    // IMMEDIATE takes the write lock up front, so two processes can't both pass the check.
    return db.transaction(() => {
      const v = this.get(name, day);
      if (v + delta > limit) return false;
      db.prepare(`INSERT INTO daily_counters (name, day, value) VALUES (?, ?, ?)
        ON CONFLICT (name, day) DO UPDATE SET value = excluded.value`).run(name, day, v + delta);
      return true;
    }).immediate();
  }

  add(name: string, day: string, delta: number): void {
    this.db().prepare(`INSERT INTO daily_counters (name, day, value) VALUES (?, ?, max(0, ?))
      ON CONFLICT (name, day) DO UPDATE SET value = max(0, value + ?)`).run(name, day, delta, delta);
  }
}

let counters: SqliteCounters | undefined;
/** The app's shared persistent counters. */
export const appCounters = (): DailyCounters => (counters ??= new SqliteCounters(appDb));

/** String key -> JSON value, newest `max` entries kept. */
export interface JsonCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
}

export function memoryCache<T>(max: number): JsonCache<T> {
  const m = new Map<string, T>();
  return {
    get: (key) => m.get(key),
    set(key, value) {
      m.delete(key);
      if (m.size >= max) m.delete(m.keys().next().value!);
      m.set(key, value);
    },
  };
}

export class SqliteCache<T> implements JsonCache<T> {
  private ready?: Database.Database;
  private writes = 0;
  constructor(private open: () => Database.Database, private table: string, private max: number) {
    if (!/^[a-z_]+$/.test(table)) throw new Error("bad table name");
  }

  private db(): Database.Database {
    if (!this.ready) {
      const db = this.open();
      db.exec(`CREATE TABLE IF NOT EXISTS ${this.table} (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL)`);
      this.ready = db;
    }
    return this.ready;
  }

  get(key: string): T | undefined {
    const r = this.db().prepare(`SELECT value FROM ${this.table} WHERE key = ?`).get(key) as { value: string } | undefined;
    if (!r) return undefined;
    try { return JSON.parse(r.value) as T; } catch { return undefined; }
  }

  set(key: string, value: T): void {
    const db = this.db();
    db.prepare(`INSERT INTO ${this.table} (key, value, created_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`).run(key, JSON.stringify(value), Date.now());
    // Trim now and then rather than on every write.
    if (++this.writes % 20 === 1) {
      db.prepare(`DELETE FROM ${this.table} WHERE key NOT IN (SELECT key FROM ${this.table} ORDER BY created_at DESC LIMIT ?)`).run(this.max);
    }
  }
}
