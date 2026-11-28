// Chat history. CopilotKit's runs (every event of every chat) are stored by its SqliteAgentRunner in cogito-threads.db,
// next to the app database on the /data volume, so a chat can be reopened after a redeploy. Each thread is owned by the
// browser identity that started it (lib/auth.ts), and only that identity can list, read or continue it.
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { SqliteAgentRunner } from "@copilotkit/sqlite-runner";
import { appDbPath } from "./appdb";

/** In memory during `next build` (no volume) or with an in-memory app database. */
export function threadsDbPath(env: Record<string, string | undefined> = process.env): string {
  const app = appDbPath(env);
  return app === ":memory:" ? ":memory:" : join(dirname(app), "cogito-threads.db");
}

let runner: SqliteAgentRunner | undefined;
export const threadRunner = () => (runner ??= new SqliteAgentRunner({ dbPath: threadsDbPath() }));

export type ChatSummary = { id: string; title: string; updatedAt: string };

const TITLE_MAX = 60;

/** First line of the first user message, without attachment notes, cut to TITLE_MAX. */
export function chatTitle(input: unknown): string {
  const messages = (input as { messages?: { role?: string; content?: unknown }[] } | null)?.messages ?? [];
  const first = messages.find((m) => m?.role === "user");
  const c = first?.content;
  const text = typeof c === "string"
    ? c
    : Array.isArray(c) ? c.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join(" ") : "";
  const clean = text.replace(/\[Attached file:[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
  if (!clean) return Array.isArray(c) && c.length ? "Attached file" : "New chat";
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean;
}

let reader: Database.Database | undefined;
function readDb(): Database.Database | null {
  const path = threadsDbPath();
  if (path === ":memory:" || !existsSync(path)) return null;
  reader ??= new Database(path, { readonly: true, fileMustExist: true });
  return reader;
}

/** This identity's chats, most recently active first. */
export function listChats(owner: string, limit = 50): ChatSummary[] {
  threadRunner(); // creates the tables on first use
  const db = readDb();
  if (!db) return [];
  const rows = db.prepare(`
    SELECT o.thread_id AS id, MAX(r.created_at) AS updated,
      (SELECT input FROM agent_runs f WHERE f.thread_id = o.thread_id ORDER BY f.created_at ASC LIMIT 1) AS first_input
    FROM thread_owners o JOIN agent_runs r ON r.thread_id = o.thread_id
    WHERE o.owner_id = ?
    GROUP BY o.thread_id ORDER BY updated DESC LIMIT ?`).all(owner, limit) as { id: string; updated: number; first_input: string | null }[];
  return rows.map((r) => {
    let input: unknown = null;
    try { input = r.first_input ? JSON.parse(r.first_input) : null; } catch { /* keep default title */ }
    return { id: r.id, title: chatTitle(input), updatedAt: new Date(r.updated).toISOString() };
  });
}
