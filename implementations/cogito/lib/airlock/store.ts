// Per-turn Airlock results (badge, trace id), next to the response metrics, so the chat can show the badge
// under each answer, also after a reload.
import type Database from "better-sqlite3";
import { appDb } from "../appdb";
import type { Badge } from "./badges";
import type { InnerDoorAttempt } from "./inner-door";

export type AirlockTurn = { turn: number; badge: Badge; traceId?: string; attempts?: InnerDoorAttempt[]; failedClosed?: string };

export class AirlockStore {
  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS airlock_turns (
      owner TEXT NOT NULL, thread_id TEXT NOT NULL, turn INTEGER NOT NULL, run_id TEXT NOT NULL,
      badge TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (owner, thread_id, turn))`);
  }

  save(owner: string, threadId: string, runId: string, t: AirlockTurn) {
    const { turn, badge, ...detail } = t;
    this.db.prepare(`INSERT INTO airlock_turns (owner, thread_id, turn, run_id, badge, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner, thread_id, turn) DO UPDATE SET run_id = excluded.run_id, badge = excluded.badge, detail = excluded.detail, created_at = excluded.created_at`)
      .run(owner, threadId, turn, runId, badge, JSON.stringify(detail), new Date().toISOString());
  }

  list(owner: string, threadId: string): AirlockTurn[] {
    const rows = this.db.prepare("SELECT turn, badge, detail FROM airlock_turns WHERE owner = ? AND thread_id = ? ORDER BY turn")
      .all(owner, threadId) as { turn: number; badge: Badge; detail: string }[];
    return rows.map((r) => ({ turn: r.turn, badge: r.badge, ...JSON.parse(r.detail) }));
  }

  /** A turn answered without code (or a regenerated turn that no longer ran code) has no badge. */
  clear(owner: string, threadId: string, turn: number) {
    this.db.prepare("DELETE FROM airlock_turns WHERE owner = ? AND thread_id = ? AND turn = ?").run(owner, threadId, turn);
  }
}

let store: AirlockStore | undefined;
export const airlockStore = () => (store ??= new AirlockStore(appDb()));
