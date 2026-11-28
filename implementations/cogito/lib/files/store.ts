// Attachment metadata and parsed content live in SQLite (cogito-app.db, next to the Mastra database);
// raw bytes go to the blob store (R2 or local folder). Every lookup is scoped to the owner (the login's
// session identity), and the sandbox only ever sees the files of the current thread.
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { appDb, localDataDir } from "../appdb";
import { blobDir, createBlobStore, type BlobStore } from "./blobs";
import { MAX_FILES_PER_THREAD, parseFile, summarize, type FileKind, type ParsedFile } from "./parse";

export type FileMeta = {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: FileKind;
  summary: string;
  threadId: string | null;
  createdAt: string;
  /** Tables: one entry per sheet. */
  sheets?: { name: string; columns: string[]; rows: number; truncated: boolean }[];
  pages?: number;
  chars?: number;
  /** Images: pixel size, when the header has it. */
  width?: number;
  height?: number;
};

const ID_RE = /^f_[a-z0-9]{20}$/;
export const isFileId = (id: string) => ID_RE.test(id);
const newId = () => `f_${randomBytes(15).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "0").slice(0, 20)}`;

/** SQL-friendly table name from a sheet name: lowercase letters, digits and underscores, unique within the thread. */
export function tableName(name: string, taken: Set<string>): string {
  let base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "data";
  if (/^[0-9]/.test(base)) base = `t_${base}`;
  if (/^sqlite_/.test(base)) base = `t_${base}`;
  let t = base, n = 2;
  while (taken.has(t)) t = `${base}_${n++}`;
  taken.add(t);
  return t;
}

type DbRow = { id: string; owner: string; thread_id: string | null; name: string; mime: string; size: number; kind: FileKind; summary: string; blob_key: string; meta: string; content: string; created_at: string };

export class FileStore {
  constructor(private db: Database.Database, private blobs: BlobStore) {
    db.exec(`CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, thread_id TEXT, name TEXT NOT NULL, mime TEXT NOT NULL,
      size INTEGER NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL, blob_key TEXT NOT NULL,
      meta TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL)`);
    db.exec("CREATE INDEX IF NOT EXISTS files_owner_thread ON files(owner, thread_id)");
  }

  get blobKind() { return this.blobs.kind; }

  private toMeta(r: Pick<DbRow, "id" | "name" | "mime" | "size" | "kind" | "summary" | "thread_id" | "created_at" | "meta">): FileMeta {
    return { id: r.id, name: r.name, mime: r.mime, size: r.size, kind: r.kind, summary: r.summary, threadId: r.thread_id, createdAt: r.created_at, ...JSON.parse(r.meta) };
  }

  /**
   * Parse, store the raw bytes, record the metadata. Throws FileError with a user-facing message.
   * Files start unbound; the message that sends them binds them to its thread (bindToThread).
   */
  async add(input: { owner: string; name: string; mime: string; bytes: Uint8Array }): Promise<FileMeta> {
    const name = cleanName(input.name);
    const parsed = await parseFile(name, input.mime, input.bytes);
    const id = newId();
    const meta = describe(parsed);
    const key = `${input.owner}/${id}`;
    // Images are stored under the type their bytes really are (the browser's guess can be wrong or empty).
    const mime = parsed.image?.mime ?? (input.mime || "application/octet-stream");
    await this.blobs.put(key, input.bytes, mime);
    const createdAt = new Date().toISOString();
    this.db.prepare(`INSERT INTO files (id, owner, thread_id, name, mime, size, kind, summary, blob_key, meta, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.owner, null, name, mime, input.bytes.byteLength,
      parsed.kind, summarize(parsed), key, JSON.stringify(meta), JSON.stringify(parsed), createdAt,
    );
    return this.get(input.owner, id)!;
  }

  get(owner: string, id: string): FileMeta | null {
    if (!isFileId(id)) return null;
    const r = this.db.prepare("SELECT * FROM files WHERE id = ? AND owner = ?").get(id, owner) as DbRow | undefined;
    return r ? this.toMeta(r) : null;
  }

  listThread(owner: string, threadId: string): FileMeta[] {
    const rows = this.db.prepare("SELECT * FROM files WHERE owner = ? AND thread_id = ? ORDER BY created_at, id").all(owner, threadId) as DbRow[];
    return rows.map((r) => this.toMeta(r));
  }

  /**
   * Attach a file to a thread when a message that references it is sent. A file uploaded before the chat had a
   * thread is bound to the first thread that uses it; a file already in another thread stays there (returns null).
   */
  bindToThread(owner: string, id: string, threadId: string): FileMeta | null {
    const f = this.get(owner, id);
    if (!f) return null;
    if (f.threadId === threadId) return f;
    if (f.threadId !== null) return null;
    if (this.listThread(owner, threadId).length >= MAX_FILES_PER_THREAD) return null;
    this.db.prepare("UPDATE files SET thread_id = ? WHERE id = ? AND owner = ? AND thread_id IS NULL").run(threadId, id, owner);
    return this.get(owner, id);
  }

  content(owner: string, id: string): ParsedFile | null {
    if (!isFileId(id)) return null;
    const r = this.db.prepare("SELECT content FROM files WHERE id = ? AND owner = ?").get(id, owner) as { content: string } | undefined;
    return r ? JSON.parse(r.content) : null;
  }

  async raw(owner: string, id: string): Promise<{ meta: FileMeta; bytes: Uint8Array } | null> {
    if (!isFileId(id)) return null;
    const r = this.db.prepare("SELECT * FROM files WHERE id = ? AND owner = ?").get(id, owner) as DbRow | undefined;
    if (!r) return null;
    const bytes = await this.blobs.get(r.blob_key);
    return bytes ? { meta: this.toMeta(r), bytes } : null;
  }

  /** A file's bytes only if it belongs to this owner and is attached to this thread (what the main model may see). */
  async rawInThread(owner: string, threadId: string, id: string): Promise<{ meta: FileMeta; bytes: Uint8Array } | null> {
    const f = this.get(owner, id);
    if (!f || f.threadId !== threadId) return null;
    return this.raw(owner, id);
  }
}

function cleanName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // Drop control characters and brackets (the attachment note uses [ ] and ·), keep the rest readable.
  const clean = base.replace(/[\u0000-\u001f\u007f[\]·]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
  return clean || "file";
}

function describe(parsed: ParsedFile): Omit<FileMeta, "id" | "name" | "mime" | "size" | "kind" | "summary" | "threadId" | "createdAt"> {
  if (parsed.sheets) {
    return { sheets: parsed.sheets.map((s) => ({ name: s.name, columns: s.columns, rows: s.totalRows, truncated: s.truncated })) };
  }
  if (parsed.kind === "pdf") return { pages: parsed.pages?.length ?? 0, chars: (parsed.pages ?? []).reduce((a, p) => a + p.length, 0) };
  if (parsed.kind === "text") return { chars: parsed.text?.length ?? 0 };
  if (parsed.image) return { ...(parsed.image.width ? { width: parsed.image.width, height: parsed.image.height } : {}) };
  return {};
}

export function createFileStore(env: Record<string, string | undefined> = process.env, db: Database.Database = appDb()): FileStore {
  return new FileStore(db, createBlobStore(env.FILES_DIR?.trim() || blobDir(localDataDir(env)), env));
}

let store: FileStore | undefined;
/** Lazily opened so importing this module (e.g. during `next build`) touches no disk. */
export function fileStore(): FileStore {
  store ??= createFileStore();
  return store;
}
