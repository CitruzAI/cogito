// BIRD mini-dev (SQLite) on disk, as evals/prepare_bird.py leaves it:
//   <dir>/questions.json   the 500 questions (question_id, db_id, question, evidence, SQL, difficulty)
//   <dir>/db/<db_id>.sqlite
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { BirdQuestion } from "./slice";
import type { Cell } from "./grade";

export const BIRD_DIR = () => process.env.BIRD_DIR || path.join(process.cwd(), "evals", ".data", "bird");

export function loadQuestions(dir = BIRD_DIR()): BirdQuestion[] {
  const file = path.join(dir, "questions.json");
  if (!fs.existsSync(file)) throw new Error(`${file} not found: run python3 evals/prepare_bird.py first`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as BirdQuestion[];
}

export const dbPathFor = (dbId: string, dir = BIRD_DIR()) => path.join(dir, "db", `${dbId}.sqlite`);

/** Runs the gold SQL and returns the rows as arrays (column order kept). */
export function goldRows(q: BirdQuestion, dir = BIRD_DIR()): Cell[][] {
  const db = new Database(dbPathFor(q.db_id, dir), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(q.SQL).raw(true).all() as Cell[][];
  } finally {
    db.close();
  }
}
