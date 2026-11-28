import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { FileError, parseFile, summarize, uniqueColumns } from "../lib/files/parse";
import { IMAGE_REJECTED } from "../lib/files/limits";
import { FileStore, isFileId, tableName } from "../lib/files/store";
import { FallbackBlobStore, LocalBlobStore, R2BlobStore, createBlobStore, probeBlobStore, r2ConfigFromEnv, safeKey } from "../lib/files/blobs";
import { FilesBinding } from "../lib/files/binding";
import { attachmentNote, rewriteContent, rewriteInput } from "../lib/files/middleware";
import { splitAttachments } from "../app/components/attachments";
import { runCode } from "../lib/sandbox";
import { bindingTypes } from "../lib/bindings";

const enc = (s: string) => new TextEncoder().encode(s);

async function xlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const a = wb.addWorksheet("Sales 2024");
  a.addRow(["Region", "Units", "Price", "When"]);
  a.addRow(["North", 10, 2.5, new Date("2024-01-05T00:00:00Z")]);
  a.addRow(["South", 4, { formula: "1+1", result: 2 }, new Date("2024-02-01T00:00:00Z")]);
  const b = wb.addWorksheet("Notes");
  b.addRow(["Note"]);
  b.addRow([{ richText: [{ text: "Hello " }, { text: "world" }] }]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

function pdf(pages: string[]): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    for (const p of pages) { doc.addPage(); doc.text(p); }
    doc.end();
  });
}

test("CSV: header row, typed numbers, BOM dropped, blank and repeated headers fixed", async () => {
  const p = await parseFile("sales.csv", "text/csv", enc("﻿region,units,,units\nNorth,10,x,1\nSouth,4.5,,2\n\n"));
  assert.equal(p.kind, "table");
  const s = p.sheets![0];
  assert.equal(s.name, "sales");
  assert.deepEqual(s.columns, ["region", "units", "column_3", "units_2"]);
  assert.deepEqual(s.rows, [
    { region: "North", units: 10, column_3: "x", units_2: 1 },
    { region: "South", units: 4.5, column_3: null, units_2: 2 },
  ]);
  assert.equal(summarize(p), "table, 2 rows × 4 columns");
  assert.deepEqual(uniqueColumns(["A", "a", ""]), ["A", "a_2", "column_3"]);
});

test("TSV, text, Markdown and JSON", async () => {
  const tsv = await parseFile("x.tsv", "", enc("a\tb\n1\t2\n"));
  assert.deepEqual(tsv.sheets![0].rows, [{ a: 1, b: 2 }]);
  const md = await parseFile("notes.md", "", enc("# Title\nbody"));
  assert.equal(md.kind, "text");
  assert.equal(md.text, "# Title\nbody");
  const arr = await parseFile("rows.json", "application/json", enc('[{"a":1},{"a":2,"b":"x"}]'));
  assert.equal(arr.kind, "table");
  assert.deepEqual(arr.sheets![0].columns, ["a", "b"]);
  assert.deepEqual(arr.sheets![0].rows[0], { a: 1, b: null });
  const obj = await parseFile("cfg.json", "", enc('{"k":[1,2]}'));
  assert.equal(obj.kind, "json");
  assert.deepEqual(obj.data, { k: [1, 2] });
  await assert.rejects(parseFile("bad.json", "", enc("{nope")), (e: unknown) => e instanceof FileError && /couldn't be parsed/.test(e.message));
});

test("XLSX: one table per sheet, formula results, dates and rich text", async () => {
  const p = await parseFile("book.xlsx", "", await xlsx());
  assert.equal(p.kind, "table");
  assert.deepEqual(p.sheets!.map((s) => s.name), ["Sales 2024", "Notes"]);
  const [sales, notes] = p.sheets!;
  assert.deepEqual(sales.columns, ["Region", "Units", "Price", "When"]);
  assert.deepEqual(sales.rows[1], { Region: "South", Units: 4, Price: 2, When: "2024-02-01T00:00:00.000Z" });
  assert.deepEqual(notes.rows, [{ Note: "Hello world" }]);
  assert.match(summarize(p), /^workbook, 2 sheets/);
});

test("PDF: text per page", async () => {
  const p = await parseFile("report.pdf", "application/pdf", await pdf(["First page text", "Second page text"]));
  assert.equal(p.kind, "pdf");
  assert.equal(p.pages!.length, 2);
  assert.match(p.pages![1], /Second page text/);
  assert.match(summarize(p), /^PDF, 2 pages, \d+ characters of text$/);
});

test("rejects unsupported image formats, fake images, unsupported types, empty and oversized files", async () => {
  await assert.rejects(parseFile("photo.png", "image/png", enc("x")), (e: unknown) => e instanceof FileError && e.message === IMAGE_REJECTED && e.status === 415, "not really a PNG");
  await assert.rejects(parseFile("photo.heic", "image/heic", enc("x")), (e: unknown) => e instanceof FileError && e.message === IMAGE_REJECTED && e.status === 415);
  await assert.rejects(parseFile("logo.svg", "image/svg+xml", enc("<svg/>")), (e: unknown) => e instanceof FileError && e.message === IMAGE_REJECTED);
  await assert.rejects(parseFile("a.exe", "application/octet-stream", enc("x")), (e: unknown) => e instanceof FileError && e.status === 415);
  await assert.rejects(parseFile("old.xls", "", enc("x")), /\.xlsx or CSV/);
  await assert.rejects(parseFile("a.csv", "", new Uint8Array()), /empty/);
  await assert.rejects(parseFile("a.csv", "", new Uint8Array(10 * 1024 * 1024 + 1)), (e: unknown) => e instanceof FileError && e.status === 413);
});

function newStore() {
  const dir = mkdtempSync(join(tmpdir(), "cogito-files-"));
  return new FileStore(new Database(":memory:"), new LocalBlobStore(join(dir, "uploads")));
}

test("store: owner-scoped, raw bytes kept, files bind to the first thread that sends them", async () => {
  const store = newStore();
  const f = await store.add({ owner: "session-a", name: "../../etc/sales[1].csv", mime: "text/csv", bytes: enc("a,b\n1,2\n") });
  assert.ok(isFileId(f.id));
  assert.equal(f.name, "sales1.csv", "path parts and note brackets are stripped from the name");
  assert.equal(f.threadId, null);
  assert.equal(store.get("session-b", f.id), null, "another login can't see it");
  assert.equal((await store.raw("session-b", f.id)), null);
  assert.deepEqual([...(await store.raw("session-a", f.id))!.bytes], [...enc("a,b\n1,2\n")]);
  assert.equal(store.bindToThread("session-b", f.id, "t1"), null);
  assert.equal(store.bindToThread("session-a", f.id, "t1")?.threadId, "t1");
  assert.equal(store.bindToThread("session-a", f.id, "t2"), null, "a file stays in its chat");
  assert.equal(store.bindToThread("session-a", f.id, "t1")?.threadId, "t1", "binding again is a no-op");
  assert.deepEqual(store.listThread("session-a", "t1").map((x) => x.id), [f.id]);
  assert.deepEqual(store.listThread("session-a", "t2"), []);
});

test("table names are SQL-safe and unique", () => {
  const taken = new Set<string>();
  assert.equal(tableName("Sales 2024", taken), "sales_2024");
  assert.equal(tableName("sales-2024", taken), "sales_2024_2");
  assert.equal(tableName("2024", taken), "t_2024");
  assert.equal(tableName("!!!", taken), "data");
  assert.equal(tableName("sqlite_master", taken), "t_sqlite_master");
});

async function threadWithFiles() {
  const store = newStore();
  const csv = await store.add({ owner: "o", name: "sales.csv", mime: "text/csv", bytes: enc("region,units\nNorth,10\nSouth,4\nNorth,6\n") });
  const book = await store.add({ owner: "o", name: "sales.xlsx", mime: "", bytes: await xlsx() });
  const doc = await store.add({ owner: "o", name: "report.pdf", mime: "application/pdf", bytes: await pdf(["Alpha", "Beta"]) });
  const other = await store.add({ owner: "o", name: "other.csv", mime: "text/csv", bytes: enc("x\n1\n") });
  for (const f of [csv, book, doc]) store.bindToThread("o", f.id, "t1");
  store.bindToThread("o", other.id, "t2");
  return { store, csv, book, doc, files: new FilesBinding(store, { owner: "o", threadId: "t1" }) };
}

test("files binding: list, SQL over every table, rows, text, read-only", async () => {
  const { files } = await threadWithFiles();
  const list = files.list();
  assert.deepEqual(list.map((f) => f.name), ["sales.csv", "sales.xlsx", "report.pdf"], "only this chat's files");
  assert.deepEqual(list[0].sheets!.map((s) => s.table), ["sales"]);
  assert.deepEqual(list[1].sheets!.map((s) => s.table), ["sales_2024", "notes"]);
  assert.equal(list[2].pages, 2);

  const q = files.query("SELECT region, SUM(units) AS total FROM sales GROUP BY region ORDER BY total DESC");
  assert.deepEqual(q.rows, [{ region: "North", total: 16 }, { region: "South", total: 4 }]);
  assert.deepEqual(files.query('SELECT "Units" FROM sales_2024 WHERE "Region" = ?', ["North"]).rows, [{ Units: 10 }]);
  assert.throws(() => files.query("DELETE FROM sales"), /read-only|SELECT/);
  assert.throws(() => files.query("SELECT * FROM missing_table"), /no such table/);

  const page = files.rows("sales.csv", { offset: 1, limit: 1 });
  assert.deepEqual(page.rows, [{ region: "South", units: 4 }]);
  assert.equal(page.totalRows, 3);
  assert.equal(page.truncated, true);
  assert.equal(files.rows("SALES.XLSX", { sheet: "notes" }).rows[0].Note, "Hello world");
  assert.throws(() => files.rows("report.pdf"), /files\.text/);

  assert.match(files.text("report.pdf", { page: 2 }).text, /Beta/);
  assert.match(files.text("report.pdf").text, /--- page 1 ---[\s\S]*Alpha[\s\S]*--- page 2 ---/);
  assert.throws(() => files.text("other.csv"), /no attached file "other.csv"/);
  files.close();
});

test("sandbox: generated code reads attachments through `files`", async () => {
  const { files } = await threadWithFiles();
  const r = await runCode(`
    const names = files.list().map((f) => f.name);
    const { rows } = files.query("SELECT COUNT(*) AS n, SUM(units) AS units FROM sales");
    const pdfText = files.text("report.pdf", { page: 1 }).text;
    return { names, ...rows[0], pdfText };
  `, { files });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual(r.result, { names: ["sales.csv", "sales.xlsx", "report.pdf"], n: 3, units: 20, pdfText: "Alpha" });

  const none = await runCode(`return files.list();`);
  assert.ok(none.ok);
  assert.deepEqual(none.result, []);
  const fails = await runCode(`return files.rows("x.csv");`);
  assert.equal(fails.ok, false);
  assert.ok(bindingTypes().includes("declare const files"), "the model is told about the binding");
});

test("middleware: attachments become note lines bound to the thread; foreign ids are unavailable", async () => {
  const store = newStore();
  const mine = await store.add({ owner: "me", name: "sales.csv", mime: "text/csv", bytes: enc("a\n1\n") });
  const theirs = await store.add({ owner: "them", name: "secret.csv", mime: "text/csv", bytes: enc("a\n1\n") });
  const content = [
    { type: "text", text: "Summarise this" },
    { type: "document", source: { type: "url", value: `/api/files/${mine.id}` }, metadata: { filename: "sales.csv", cogitoFileId: mine.id } },
    { type: "document", source: { type: "url", value: `/api/files/${theirs.id}` }, metadata: { filename: "secret.csv" } },
    { type: "image", source: { type: "data", value: "xx" }, metadata: { filename: "cat.png" } },
  ];
  const out = rewriteContent(content, "me", "t1", store) as string;
  const bound = store.get("me", mine.id)!;
  assert.equal(out, `Summarise this\n\n${attachmentNote(bound)}\n[Attachment unavailable: secret.csv]\n[Attachment unavailable: cat.png]`, "an inline image the server never stored is dropped");
  assert.equal(bound.threadId, "t1");
  assert.equal(store.get("them", theirs.id)!.threadId, null, "someone else's file is never bound");

  const input = { threadId: "t1", runId: "r", messages: [{ id: "1", role: "user", content: "plain" }, { id: "2", role: "user", content }] } as any;
  const rewritten = rewriteInput(input, "me", store);
  assert.equal(rewritten.messages[0].content, "plain");
  assert.equal(rewritten.messages[1].content, out, "same note every time, so history replays identically");

  // The UI turns the note lines back into chips after a reload.
  const split = splitAttachments(out);
  assert.equal(split.text, "Summarise this");
  assert.deepEqual(split.chips.map((c) => [c.name, c.id ?? null, !!c.unavailable]), [["sales.csv", mine.id, false], ["secret.csv", null, true], ["cat.png", null, true]]);
  // Chats from before images were supported still show their old line as an unavailable chip.
  assert.deepEqual(splitAttachments("Hi\n\n[Image not sent: cat.png. Images can't be read, only CSV, Excel, JSON, text, Markdown and PDF files.]").chips, [{ name: "cat.png", summary: "image, not sent", unavailable: true }]);
  assert.deepEqual(splitAttachments(content).chips.map((c) => c.name), ["sales.csv", "secret.csv", "cat.png"]);
});

test("blob keys can't escape their folder", () => {
  assert.equal(safeKey("session-a/f_x"), "session-a/f_x");
  for (const k of ["../x", "a/../b", "/abs", "a//b", "a/b?c"]) assert.throws(() => safeKey(k));
});

test("R2: configured from env, signed S3 requests to the private bucket", async () => {
  assert.equal(r2ConfigFromEnv({ R2_ACCOUNT_ID: "acc" }), null, "all four vars are needed, else local storage");
  const cfg = r2ConfigFromEnv({ R2_ACCOUNT_ID: "acc", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "cogito-files" })!;
  const seen: { method: string; url: string; auth?: string; length?: string }[] = [];
  const fake = async (url: string, req: { method: string; headers: Record<string, string>; body?: Uint8Array }) => {
    seen.push({ method: req.method, url, auth: req.headers.authorization, length: req.headers["content-length"] });
    if (req.method === "GET" && url.endsWith("/missing")) return new Response("", { status: 404 });
    return new Response(req.method === "GET" ? "bytes" : "", { status: 200 });
  };
  const r2 = new R2BlobStore(cfg, fake);
  await r2.put("session-a/f_1", enc("hi"), "text/csv");
  assert.equal(new TextDecoder().decode((await r2.get("session-a/f_1"))!), "bytes");
  assert.equal(await r2.get("session-a/missing"), null);
  assert.equal(seen[0].method, "PUT");
  assert.equal(seen[0].url, "https://acc.r2.cloudflarestorage.com/cogito-files/session-a/f_1");
  assert.equal(seen[0].length, "2");
  assert.match(seen[0].auth ?? "", /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request/);
});

test("R2 uploads send a Content-Length over real HTTP (R2 answers 411 to chunked bodies)", async () => {
  // A stand-in for R2 that, like R2, refuses a PUT without Content-Length.
  const got: { method?: string; length?: string; chunked: boolean; bytes: number }[] = [];
  const stored = new Map<string, Buffer>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      got.push({ method: req.method, length: req.headers["content-length"], chunked: req.headers["transfer-encoding"] === "chunked", bytes: body.length });
      if (req.method === "PUT") {
        if (!req.headers["content-length"]) { res.statusCode = 411; res.end("Length Required"); return; }
        stored.set(req.url!, body); res.end(); return;
      }
      const hit = stored.get(req.url!);
      if (req.method === "GET") { if (!hit) res.statusCode = 404; res.end(hit ?? ""); return; }
      stored.delete(req.url!); res.statusCode = 204; res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const { port } = server.address() as AddressInfo;
    const r2 = new R2BlobStore({ accountId: "acc", accessKeyId: "id", secretAccessKey: "secret", bucket: "b", endpoint: `http://127.0.0.1:${port}` });
    // The same bytes the upload route stores: a PDF read from a FormData File.
    const pdfBytes = await pdf(["Hello R2"]);
    const file = new File([pdfBytes as Uint8Array<ArrayBuffer>], "report.pdf", { type: "application/pdf" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    await r2.put("session-a/f_pdf", bytes, "application/pdf");
    assert.deepEqual(got[0], { method: "PUT", length: String(bytes.byteLength), chunked: false, bytes: bytes.byteLength });
    assert.deepEqual([...(await r2.get("session-a/f_pdf"))!], [...bytes]);
    assert.equal(await r2.get("session-a/none"), null);
    await r2.delete("session-a/f_pdf");
    await probeBlobStore(r2);
  } finally {
    server.close();
  }
});

test("with R2 on, new files go to R2 and older files still read from the volume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cogito-blobs-"));
  const local = new LocalBlobStore(dir);
  await local.put("o/old", enc("before R2"));
  const objects = new Map<string, Uint8Array>();
  const fakeR2 = {
    kind: "r2" as const,
    async put(k: string, b: Uint8Array) { objects.set(k, b); },
    async get(k: string) { return objects.get(k) ?? null; },
    async delete(k: string) { objects.delete(k); },
  };
  const store = new FallbackBlobStore(fakeR2, local);
  await store.put("o/new", enc("after R2"), "text/plain");
  assert.ok(objects.has("o/new"));
  assert.equal(await local.get("o/new"), null, "new uploads don't go to the volume");
  assert.equal(new TextDecoder().decode((await store.get("o/old"))!), "before R2");
  assert.equal(new TextDecoder().decode((await store.get("o/new"))!), "after R2");
  await probeBlobStore(store);
  assert.equal([...objects.keys()].filter((k) => k.startsWith("_probe/")).length, 0, "the probe cleans up");
  assert.equal(createBlobStore(dir, {}).kind, "local");
  assert.equal(createBlobStore(dir, { R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_BUCKET: "d" }).kind, "r2");
});
