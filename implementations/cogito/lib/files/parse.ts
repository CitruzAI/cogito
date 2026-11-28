// Attachment parsing: turns an uploaded file into something sandboxed code can use.
// Tables (CSV, TSV, XLSX, JSON arrays of objects) become rows; text, Markdown and PDFs become text.
// Images (PNG, JPEG, WebP, GIF) are not parsed into data: they are checked, measured and sent to the main model as
// image input (lib/files/images.ts).
import Papa from "papaparse";

import { ACCEPT, IMAGE_REJECTED, IMAGE_TOO_LARGE, IMAGE_TYPES, isImage, isSupportedImage, MAX_FILE_BYTES, MAX_IMAGE_BYTES, type ImageFormat } from "./limits";
export { ACCEPT, IMAGE_REJECTED, isImage, MAX_FILE_BYTES, MAX_FILES_PER_THREAD, MAX_IMAGE_BYTES } from "./limits";

/** Caps on what we keep from one file, so a huge sheet can't blow up storage or the sandbox. */
export const MAX_ROWS_PER_SHEET = 200_000;
export const MAX_SHEETS = 20;
export const MAX_COLUMNS = 200;
export const MAX_TEXT_CHARS = 2_000_000;

export type Cell = string | number | boolean | null;
export type Row = Record<string, Cell>;
export type Sheet = { name: string; columns: string[]; rows: Row[]; truncated: boolean; totalRows: number };
export type FileKind = "table" | "json" | "text" | "pdf" | "image";
export type ImageInfo = { format: ImageFormat; mime: string; width?: number; height?: number };
export type ParsedFile = {
  kind: FileKind;
  /** Tables: CSV/TSV (one sheet), XLSX (one per worksheet), JSON arrays of objects (one sheet). */
  sheets?: Sheet[];
  /** JSON: the parsed value. */
  data?: unknown;
  /** Text and Markdown files. */
  text?: string;
  /** PDFs: extracted text per page. */
  pages?: string[];
  /** True when text was cut at MAX_TEXT_CHARS. */
  textTruncated?: boolean;
  /** Images: the format the bytes really are (not what the name says) and the pixel size when the header has it. */
  image?: ImageInfo;
};

export class FileError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Format = "csv" | "tsv" | "xlsx" | "json" | "text" | "pdf" | "image";
const EXTENSIONS: Record<string, Format> = {
  csv: "csv", tsv: "tsv", tab: "tsv", xlsx: "xlsx", json: "json", txt: "text", md: "text", markdown: "text", pdf: "pdf",
};
const extOf = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";

/** Which parser a file gets, from its extension first (browsers often send no or generic MIME types). */
export function formatOf(name: string, mime: string): Format {
  if (isImage(name, mime)) {
    if (isSupportedImage(name, mime)) return "image";
    throw new FileError(IMAGE_REJECTED, 415);
  }
  const byExt = EXTENSIONS[extOf(name)];
  if (byExt) return byExt;
  if (mime === "text/csv") return "csv";
  if (mime === "application/json") return "json";
  if (mime === "application/pdf") return "pdf";
  if (mime.includes("spreadsheetml")) return "xlsx";
  if (mime.startsWith("text/")) return "text";
  if (extOf(name) === "xls") throw new FileError("Old .xls workbooks aren't supported. Save it as .xlsx or CSV and try again.", 415);
  throw new FileError("That file type isn't supported. Attach a CSV, TSV, Excel (.xlsx), JSON, text, Markdown or PDF file.", 415);
}

export async function parseFile(name: string, mime: string, bytes: Uint8Array): Promise<ParsedFile> {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new FileError(`That file is over the ${MAX_FILE_BYTES / 1024 / 1024} MB limit.`, 413);
  if (bytes.byteLength === 0) throw new FileError("That file is empty.");
  const format = formatOf(name, mime);
  switch (format) {
    case "image":
      return parseImage(bytes);
    case "csv":
    case "tsv":
      return { kind: "table", sheets: [parseDelimited(decodeText(bytes), sheetName(name), format === "tsv" ? "\t" : undefined)] };
    case "xlsx":
      return { kind: "table", sheets: await parseXlsx(bytes) };
    case "json":
      return parseJson(decodeText(bytes), sheetName(name));
    case "text": {
      const { text, truncated } = capText(decodeText(bytes));
      return { kind: "text", text, ...(truncated ? { textTruncated: true } : {}) };
    }
    case "pdf":
      return parsePdf(bytes);
  }
}

/** UTF-8 with the BOM dropped; invalid bytes become U+FFFD rather than failing. */
export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
}

function capText(text: string) {
  return text.length > MAX_TEXT_CHARS ? { text: text.slice(0, MAX_TEXT_CHARS), truncated: true } : { text, truncated: false };
}

function sheetName(file: string) {
  return file.replace(/\.[^.]+$/, "") || "data";
}

/** Unique, non-empty column names (blank headers become column_N, repeats get _2, _3…). */
export function uniqueColumns(raw: unknown[]): string[] {
  const seen = new Map<string, number>();
  return raw.slice(0, MAX_COLUMNS).map((h, i) => {
    let name = String(h ?? "").trim() || `column_${i + 1}`;
    const n = seen.get(name.toLowerCase()) ?? 0;
    seen.set(name.toLowerCase(), n + 1);
    if (n > 0) name = `${name}_${n + 1}`;
    return name;
  });
}

function toCell(v: unknown): Cell {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  return JSON.stringify(v);
}

export function parseDelimited(text: string, name: string, delimiter?: string): Sheet {
  const out = Papa.parse<unknown[]>(text, { delimiter, skipEmptyLines: "greedy", dynamicTyping: true });
  const grid = out.data.filter((r) => Array.isArray(r));
  if (!grid.length) throw new FileError("That file has no rows.");
  const columns = uniqueColumns(grid[0]);
  return gridToSheet(name, columns, grid.slice(1));
}

function gridToSheet(name: string, columns: string[], body: unknown[][]): Sheet {
  const totalRows = body.length;
  const rows = body.slice(0, MAX_ROWS_PER_SHEET).map((r) => {
    const row: Row = {};
    columns.forEach((c, i) => { row[c] = toCell(r[i]); });
    return row;
  });
  return { name, columns, rows, truncated: totalRows > rows.length, totalRows };
}

async function parseXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  } catch {
    throw new FileError("That Excel file couldn't be opened. Is it a valid .xlsx (not password-protected)?");
  }
  const sheets: Sheet[] = [];
  for (const ws of wb.worksheets.slice(0, MAX_SHEETS)) {
    const grid: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const values = row.values as unknown[]; // 1-based, index 0 empty
      grid.push(values.slice(1).map(excelValue));
    });
    if (!grid.length) continue;
    const width = Math.max(...grid.map((r) => r.length));
    const header = Array.from({ length: width }, (_, i) => grid[0][i]);
    sheets.push(gridToSheet(ws.name, uniqueColumns(header), grid.slice(1)));
  }
  if (!sheets.length) throw new FileError("That workbook has no data.");
  return sheets;
}

/** ExcelJS cell values: formulas keep their cached result, rich text and links become plain text, dates ISO strings. */
function excelValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if ("result" in o) return excelValue(o.result);
  if ("richText" in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join("");
  if ("text" in o) return excelValue(o.text);
  if ("error" in o) return String(o.error);
  return JSON.stringify(o);
}

function parseJson(text: string, name: string): ParsedFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new FileError(`That JSON file couldn't be parsed: ${(e as Error).message}`);
  }
  const records = Array.isArray(data) ? data : null;
  if (records && records.length && records.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
    const keys: string[] = [];
    for (const r of records as Record<string, unknown>[]) for (const k of Object.keys(r)) if (!keys.includes(k) && keys.length < MAX_COLUMNS) keys.push(k);
    const sheet = gridToSheet(name, keys, (records as Record<string, unknown>[]).map((r) => keys.map((k) => r[k])));
    return { kind: "table", data, sheets: [sheet] };
  }
  return { kind: "json", data };
}

async function parsePdf(bytes: Uint8Array): Promise<ParsedFile> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  let pages: string[];
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    pages = (await extractText(pdf, { mergePages: false })).text as string[];
  } catch {
    throw new FileError("That PDF couldn't be read. It may be damaged or password-protected.");
  }
  let left = MAX_TEXT_CHARS;
  let truncated = false;
  const kept = pages.map((p) => {
    const t = p.replace(/[ \t]+\n/g, "\n").trim();
    if (t.length <= left) { left -= t.length; return t; }
    truncated = true;
    const cut = t.slice(0, Math.max(0, left));
    left = 0;
    return cut;
  });
  return { kind: "pdf", pages: kept, ...(truncated ? { textTruncated: true } : {}) };
}

/**
 * Checks that the bytes really are a PNG, JPEG, WebP or GIF (a renamed HEIC or SVG is refused) and reads the pixel
 * size from the header. Nothing else is decoded: the main model gets the bytes as they were uploaded.
 */
export function parseImage(bytes: Uint8Array): ParsedFile {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new FileError(IMAGE_TOO_LARGE, 413);
  const format = sniffImage(bytes);
  if (!format) throw new FileError(IMAGE_REJECTED, 415);
  return { kind: "image", image: { format, mime: IMAGE_TYPES[format], ...imageSize(format, bytes) } };
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, at + len));

export function sniffImage(b: Uint8Array): ImageFormat | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return "gif";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  return null;
}

/** Width and height from the image header; empty when the header doesn't say (the image is still accepted). */
export function imageSize(format: ImageFormat, b: Uint8Array): { width?: number; height?: number } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ok = (w: number, h: number) => (w > 0 && h > 0 ? { width: w, height: h } : {});
  try {
    switch (format) {
      case "png":
        return ascii(b, 12, 4) === "IHDR" ? ok(dv.getUint32(16), dv.getUint32(20)) : {};
      case "gif":
        return ok(dv.getUint16(6, true), dv.getUint16(8, true));
      case "webp": {
        const chunk = ascii(b, 12, 4);
        if (chunk === "VP8 ") return ok(dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff);
        if (chunk === "VP8L") { const v = dv.getUint32(21, true); return ok((v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1); }
        if (chunk === "VP8X") return ok((dv.getUint32(24, true) & 0xffffff) + 1, (dv.getUint32(27, true) & 0xffffff) + 1);
        return {};
      }
      case "jpeg": {
        // Walk the markers to the first start-of-frame (SOF0–SOF15, except DHT C4, JPG C8 and DAC CC).
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) return {};
          const marker = b[i + 1];
          if (marker === 0xff) { i++; continue; }
          if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
          const len = dv.getUint16(i + 2);
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return ok(dv.getUint16(i + 7), dv.getUint16(i + 5));
          if (marker === 0xda || len < 2) return {};
          i += 2 + len;
        }
        return {};
      }
    }
  } catch {
    return {};
  }
}

/** One-line description used in the attachment note the model sees and in the file chip. */
export function summarize(parsed: ParsedFile): string {
  const n = (x: number) => x.toLocaleString("en-US");
  switch (parsed.kind) {
    case "table": {
      const s = parsed.sheets ?? [];
      const kept = (x: Sheet) => (x.truncated ? `, first ${n(x.rows.length)} kept` : "");
      if (s.length === 1) return `table, ${n(s[0].totalRows)} rows × ${s[0].columns.length} columns${kept(s[0])}`;
      return `workbook, ${s.length} sheets (${s.map((x) => `${x.name}: ${n(x.totalRows)} rows${kept(x)}`).join("; ")})`;
    }
    case "json":
      return Array.isArray(parsed.data) ? `JSON array, ${n(parsed.data.length)} items` : "JSON document";
    case "text":
      return `text, ${n(parsed.text?.length ?? 0)} characters`;
    case "pdf": {
      const chars = (parsed.pages ?? []).reduce((a, p) => a + p.length, 0);
      return chars === 0
        ? `PDF, ${parsed.pages?.length ?? 0} pages, no text layer (scanned?)`
        : `PDF, ${n(parsed.pages?.length ?? 0)} pages, ${n(chars)} characters of text`;
    }
    case "image": {
      const i = parsed.image;
      const fmt = i ? (i.format === "jpeg" ? "JPEG" : i.format === "webp" ? "WebP" : i.format.toUpperCase()) : "";
      return `image${fmt ? `, ${fmt}` : ""}${i?.width && i.height ? `, ${i.width}×${i.height}` : ""}`;
    }
  }
}
