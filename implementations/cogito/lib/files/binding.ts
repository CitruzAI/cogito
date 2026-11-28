// The `files` sandbox binding: read-only access to the current chat's attachments.
// Tables can be queried with SQL (an in-memory SQLite built from the parsed rows), or read as rows.
import Database from "better-sqlite3";
import { tableName, type FileMeta, type FileStore } from "./store";
import type { Row } from "./parse";

export const MAX_FILE_ROWS = 5_000;
export const MAX_FILE_TEXT = 100_000;
export const MAX_QUERY_ROWS = 500;
export const MAX_JSON_CHARS = 1_000_000;

export type FileScope = { owner: string; threadId: string };

export type FileInfo = {
  id: string;
  name: string;
  kind: FileMeta["kind"];
  summary: string;
  size: number;
  sheets?: { name: string; table: string; columns: string[]; rows: number; truncated: boolean }[];
  pages?: number;
  chars?: number;
  width?: number;
  height?: number;
};

/** The thread's files in upload order, each sheet with a SQL table name that is unique within the thread. */
function withTables(files: FileMeta[]) {
  const taken = new Set<string>();
  return files.map((f) => ({ file: f, tables: (f.sheets ?? []).map((s) => tableName(s.name, taken)) }));
}

const info = ({ file: f, tables }: { file: FileMeta; tables: string[] }): FileInfo => ({
  id: f.id, name: f.name, kind: f.kind, summary: f.summary, size: f.size,
  ...(f.sheets ? { sheets: f.sheets.map((s, i) => ({ name: s.name, table: tables[i], columns: s.columns, rows: s.rows, truncated: s.truncated })) } : {}),
  ...(f.pages !== undefined ? { pages: f.pages } : {}),
  ...(f.chars !== undefined ? { chars: f.chars } : {}),
  ...(f.width !== undefined ? { width: f.width, height: f.height } : {}),
});

/** Images aren't data code can read: the model sees them directly in the user's message. */
const IMAGE_HINT = "is an image. You can see it in the user's message; code can't read its pixels";

const clampInt = (v: unknown, dflt: number, min: number, max: number) => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.min(max, Math.max(min, n));
};

/** Per-run view of one thread's files. Built by the sandbox for each run_code call. */
export class FilesBinding {
  private db: Database.Database | undefined;
  constructor(private store: FileStore, private scope: FileScope) {}

  list(): FileInfo[] {
    return withTables(this.store.listThread(this.scope.owner, this.scope.threadId)).map(info);
  }

  /** By id, exact name, or case-insensitive name. */
  private find(ref: unknown): FileMeta {
    if (typeof ref !== "string" || !ref) throw new Error("files: pass a file id or name (see files.list())");
    const all = this.store.listThread(this.scope.owner, this.scope.threadId);
    const f = all.find((x) => x.id === ref) ?? all.find((x) => x.name === ref) ?? all.find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!f) throw new Error(`files: no attached file "${ref}" in this chat. Attached: ${all.map((x) => x.name).join(", ") || "none"}`);
    return f;
  }

  rows(ref: unknown, opts: { sheet?: unknown; offset?: unknown; limit?: unknown } = {}) {
    const f = this.find(ref);
    const parsed = this.store.content(this.scope.owner, f.id);
    const sheets = parsed?.sheets;
    if (f.kind === "image") throw new Error(`files.rows: "${f.name}" ${IMAGE_HINT}`);
    if (!sheets?.length) throw new Error(`files.rows: "${f.name}" is ${f.kind === "pdf" ? "a PDF" : "not a table"}; use files.text()`);
    const sheet = opts.sheet === undefined ? sheets[0] : sheets.find((s) => s.name === opts.sheet || s.name.toLowerCase() === String(opts.sheet).toLowerCase());
    if (!sheet) throw new Error(`files.rows: no sheet "${String(opts.sheet)}". Sheets: ${sheets.map((s) => s.name).join(", ")}`);
    const offset = clampInt(opts.offset, 0, 0, sheet.rows.length);
    const limit = clampInt(opts.limit, MAX_FILE_ROWS, 1, MAX_FILE_ROWS);
    const rows = sheet.rows.slice(offset, offset + limit);
    return {
      file: f.name, sheet: sheet.name, columns: sheet.columns, rows, offset,
      totalRows: sheet.rows.length, truncated: offset + rows.length < sheet.rows.length,
      ...(sheet.truncated ? { note: `Only the first ${sheet.rows.length.toLocaleString("en-US")} of ${sheet.totalRows.toLocaleString("en-US")} rows were kept from this file.` } : {}),
    };
  }

  text(ref: unknown, opts: { page?: unknown; offset?: unknown; limit?: unknown } = {}) {
    const f = this.find(ref);
    const parsed = this.store.content(this.scope.owner, f.id);
    if (!parsed) throw new Error("files.text: file content is missing");
    if (parsed.kind === "image") throw new Error(`files.text: "${f.name}" ${IMAGE_HINT}`);
    let text: string;
    let pages: number | undefined;
    if (parsed.kind === "pdf") {
      const all = parsed.pages ?? [];
      pages = all.length;
      if (opts.page !== undefined) {
        const p = clampInt(opts.page, 1, 1, Math.max(1, all.length));
        text = all[p - 1] ?? "";
      } else {
        text = all.map((t, i) => `--- page ${i + 1} ---\n${t}`).join("\n\n");
      }
    } else if (parsed.kind === "text") {
      text = parsed.text ?? "";
    } else if (parsed.kind === "json" || parsed.data !== undefined) {
      text = JSON.stringify(parsed.data, null, 2);
    } else {
      throw new Error(`files.text: "${f.name}" is a table; use files.query() or files.rows()`);
    }
    const offset = clampInt(opts.offset, 0, 0, text.length);
    const limit = clampInt(opts.limit, MAX_FILE_TEXT, 1, MAX_FILE_TEXT);
    const out = text.slice(offset, offset + limit);
    return {
      file: f.name, text: out, offset, totalChars: text.length, truncated: offset + out.length < text.length,
      ...(pages !== undefined ? { pages } : {}),
      ...(parsed.textTruncated ? { note: "The file's text was cut at upload because it was very long." } : {}),
    };
  }

  json(ref: unknown) {
    const f = this.find(ref);
    const parsed = this.store.content(this.scope.owner, f.id);
    if (parsed?.kind === "image") throw new Error(`files.json: "${f.name}" ${IMAGE_HINT}`);
    if (parsed?.data === undefined) throw new Error(`files.json: "${f.name}" is not a JSON file`);
    if (JSON.stringify(parsed.data).length > MAX_JSON_CHARS) {
      throw new Error(`files.json: "${f.name}" is too large to load whole; ${parsed.sheets ? "use files.query() or files.rows()" : "use files.text() with offset/limit"}`);
    }
    return parsed.data;
  }

  /** Read-only SQL over every table in this chat's files (table names come from files.list()). */
  query(sql: unknown, params: unknown[] = []) {
    if (typeof sql !== "string") throw new Error("files.query: pass a SQL string");
    const stmt = this.sqlite().prepare(sql);
    if (!stmt.reader) throw new Error("files.query: only read-only SELECT statements are allowed");
    const rows = stmt.all(...(params as never[])) as Row[];
    return rows.length > MAX_QUERY_ROWS
      ? { rows: rows.slice(0, MAX_QUERY_ROWS), truncated: true, totalRows: rows.length }
      : { rows, truncated: false, totalRows: rows.length };
  }

  private sqlite(): Database.Database {
    if (this.db) return this.db;
    const db = new Database(":memory:");
    const files = withTables(this.store.listThread(this.scope.owner, this.scope.threadId)).filter((x) => x.tables.length);
    if (!files.length) { db.close(); throw new Error("files.query: no tables are attached to this chat"); }
    for (const { file: f, tables } of files) {
      const parsed = this.store.content(this.scope.owner, f.id);
      parsed?.sheets?.forEach((sheet, i) => {
        const table = tables[i];
        if (!table) return;
        const cols = sheet.columns.map((c) => ({ name: c, type: columnType(sheet.rows, c) }));
        db.exec(`CREATE TABLE "${table}" (${cols.map((c) => `${quoteIdent(c.name)} ${c.type}`).join(", ")})`);
        const insert = db.prepare(`INSERT INTO "${table}" VALUES (${cols.map(() => "?").join(", ")})`);
        db.transaction(() => {
          for (const r of sheet.rows) insert.run(...cols.map((c) => sqlValue(r[c.name])));
        })();
      });
    }
    // Generated code gets the same read-only guarantee as the music-store DB.
    db.pragma("query_only = ON");
    this.db = db;
    return db;
  }

  close() {
    this.db?.close();
    this.db = undefined;
  }
}

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

function columnType(rows: Row[], col: string): "REAL" | "TEXT" {
  let numeric = false;
  for (const r of rows) {
    const v = r[col];
    if (v === null || v === undefined) continue;
    if (typeof v !== "number") return "TEXT";
    numeric = true;
  }
  return numeric ? "REAL" : "TEXT";
}

function sqlValue(v: unknown) {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as string | number;
}

export const FILES_TYPES = `
declare const files: {
  /** The files the user attached to this chat. For tables, \`sheets[].table\` is the SQL table name for files.query. Images are listed but can't be read with code: you see them in the user's message. */
  list(): { id: string; name: string; kind: "table" | "json" | "text" | "pdf" | "image"; summary: string; size: number; sheets?: { name: string; table: string; columns: string[]; rows: number; truncated: boolean }[]; pages?: number; chars?: number; width?: number; height?: number }[];
  /** Read-only SQL SELECT over every attached table (CSV/TSV, each Excel sheet, JSON arrays of objects). Quote column names with spaces: "Unit Price". Max ${MAX_QUERY_ROWS} rows. Use it for counts, sums, averages and grouping. */
  query(sql: string, params?: (string | number | null)[]): { rows: Row[]; truncated: boolean; totalRows: number };
  /** Rows of a table file by id or name (\`sheet\` for workbooks). Max ${MAX_FILE_ROWS} per call; page with offset. */
  rows(file: string, opts?: { sheet?: string; offset?: number; limit?: number }): { file: string; sheet: string; columns: string[]; rows: Row[]; offset: number; totalRows: number; truncated: boolean; note?: string };
  /** Text of a PDF, text/Markdown or JSON file. PDFs: pass \`page\` (1-based) for one page. Max ${MAX_FILE_TEXT.toLocaleString("en-US")} characters per call; page with offset. */
  text(file: string, opts?: { page?: number; offset?: number; limit?: number }): { file: string; text: string; offset: number; totalChars: number; truncated: boolean; pages?: number; note?: string };
  /** A JSON file's parsed value. */
  json(file: string): any;
};
`.trim();
