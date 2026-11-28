// Host-side PDF builder and its short-lived store (SQLite app database, so a redeploy doesn't break a download link).
// Sandboxed code only declares a ui.pdf(...) spec; this module runs outside QuickJS.
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { appDb } from "./appdb";
import fs from "node:fs";
import path from "node:path";
import { APP_NAME, APP_TAGLINE, COMPANY_NAME } from "./app-info";
import PDFDocument from "pdfkit";
import {
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  MAX_PIE_SLICES_PDF,
  PDF_TTL_MS,
  type ChartSpec,
  type PdfRef,
  type PdfSpec,
} from "./bindings";

const MAX_STORED = 50;
const ID_RE = /^[a-f0-9]{32}$/;

// Clean report palette: white page, near-black ink, Cogito blue. Printed light even when the chat is in dark mode.
const PAPER = "#ffffff";
const INK = "#1d1d1f";
const INK2 = "#48484a";
const INK3 = "#8e8e93";
const RULE = "#d1d1d6";
const RULE_SOFT = "#ececf0";
const TRACK = "#f2f2f7";
const ACCENT = "#0066cc";
const COLORS = ["#0A84FF", "#5E5CE6", "#30B0C7", "#FF9F0A", "#34C759", "#FF375F", "#AF52DE", "#8E8E93"];
/** Inter (SIL OFL, data/fonts) is embedded so the report looks the same in every viewer; Helvetica only if the files are missing. */
const FONT_DIR = path.join(process.cwd(), "data", "fonts");
const F = { regular: "Sans", medium: "Sans-Medium", bold: "Sans-Bold" } as const;
const FONT_FILES: Record<string, string> = { [F.regular]: "Inter-Regular.ttf", [F.medium]: "Inter-Medium.ttf", [F.bold]: "Inter-SemiBold.ttf" };
const FALLBACK: Record<string, string> = { [F.regular]: "Helvetica", [F.medium]: "Helvetica", [F.bold]: "Helvetica-Bold" };
/** Tabular figures, so digits line up in tables and value labels. */
const TNUM = { features: ["tnum"] as PDFKit.Mixins.OpenTypeFeatures[] };

function registerFonts(doc: PDFKit.PDFDocument) {
  for (const [name, file] of Object.entries(FONT_FILES)) {
    const full = path.join(FONT_DIR, file);
    doc.registerFont(name, fs.existsSync(full) ? full : FALLBACK[name]);
  }
}

/** A pie with more slices than this is drawn as ranked horizontal bars: easier to read and compare. */
export const MAX_PIE_SLICES = MAX_PIE_SLICES_PDF;

type StoredPdf = { id: string; title: string; filename: string; pages: number; bytes: Buffer; expiresAt: number };

// The table is created on first use, so `next build` (which imports this module) touches no disk.
let pdfDb: Database.Database | undefined;
function db(): Database.Database {
  if (!pdfDb) {
    pdfDb = appDb();
    pdfDb.exec(`CREATE TABLE IF NOT EXISTS pdfs (id TEXT PRIMARY KEY, title TEXT NOT NULL, filename TEXT NOT NULL,
      pages INTEGER NOT NULL, bytes BLOB NOT NULL, expires_at INTEGER NOT NULL)`);
    pdfDb.exec("CREATE INDEX IF NOT EXISTS pdfs_expires ON pdfs(expires_at)");
  }
  return pdfDb;
}

export function isPdfId(id: string): boolean {
  return ID_RE.test(id);
}

export function filenameFromTitle(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "report";
  return `${base}.pdf`;
}

export function putPdf(title: string, pages: number, bytes: Buffer, now = Date.now(), ttlMs = PDF_TTL_MS): PdfRef {
  const d = db();
  const id = randomBytes(16).toString("hex");
  const filename = filenameFromTitle(title);
  d.transaction(() => {
    d.prepare("DELETE FROM pdfs WHERE expires_at <= ?").run(now);
    // Keep at most MAX_STORED: drop the ones closest to expiry.
    d.prepare("DELETE FROM pdfs WHERE id IN (SELECT id FROM pdfs ORDER BY expires_at DESC LIMIT -1 OFFSET ?)").run(MAX_STORED - 1);
    d.prepare("INSERT INTO pdfs (id, title, filename, pages, bytes, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, title, filename, pages, bytes, now + ttlMs);
  })();
  return { id, title, filename, pages, bytes: bytes.length, url: `/api/pdf/${id}` };
}

export function getPdf(id: string, now = Date.now()): StoredPdf | null {
  if (!isPdfId(id)) return null;
  const r = db().prepare("SELECT id, title, filename, pages, bytes, expires_at FROM pdfs WHERE id = ?").get(id) as
    { id: string; title: string; filename: string; pages: number; bytes: Buffer; expires_at: number } | undefined;
  if (!r) return null;
  if (r.expires_at <= now) {
    db().prepare("DELETE FROM pdfs WHERE id = ?").run(id);
    return null;
  }
  return { id: r.id, title: r.title, filename: r.filename, pages: r.pages, bytes: r.bytes, expiresAt: r.expires_at };
}

export function clearPdfStore() {
  db().prepare("DELETE FROM pdfs").run();
}

export type BuildLimits = { maxPages?: number; maxBytes?: number };

export async function buildPdf(spec: PdfSpec, limits: BuildLimits = {}): Promise<{ buffer: Buffer; pages: number }> {
  const maxPages = limits.maxPages ?? MAX_PDF_PAGES;
  const maxBytes = limits.maxBytes ?? MAX_PDF_BYTES;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 48, bottom: 56, left: 56, right: 56 },
      bufferPages: true,
      autoFirstPage: true,
      info: { Title: spec.title, Creator: APP_NAME, Producer: APP_NAME },
    });

    registerFonts(doc);
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("error", reject);

    let failed: Error | undefined;
    const fail = (message: string) => {
      if (!failed) failed = new Error(message);
      throw failed;
    };

    const pageCount = () => {
      const r = doc.bufferedPageRange();
      return r.start + r.count;
    };

    const contentBottom = () => doc.page.height - doc.page.margins.bottom - 18;

    const paintBackground = () => {
      doc.save();
      doc.rect(0, 0, doc.page.width, doc.page.height).fill(PAPER);
      doc.restore();
    };

    const ensureSpace = (needed: number) => {
      if (failed) throw failed;
      if (doc.y + needed <= contentBottom()) return;
      if (pageCount() >= maxPages) fail(`ui.pdf: the report would exceed ${maxPages} pages; use fewer sections or a smaller table`);
      doc.addPage();
      if (failed) throw failed;
    };

    try {
      paintBackground();
      doc.on("pageAdded", () => {
        paintBackground();
        if (pageCount() > maxPages && !failed) {
          failed = new Error(`ui.pdf: the report would exceed ${maxPages} pages; use fewer sections or a smaller table`);
        }
      });

      drawCover(doc, spec.title);
      for (const section of spec.sections) {
        // A heading is kept on the same page as the start of what it introduces.
        if ("table" in section) {
          if (section.heading) drawHeading(doc, section.heading, ensureSpace, 20 + 20 * Math.min(3, section.table.rows.length));
          drawTable(doc, section.table, ensureSpace);
        } else if ("chart" in section) {
          // The chart's own title only adds something when it differs from the section heading and the report title.
          const same = (t?: string) => !!t && t.trim().toLowerCase() === section.chart.title.trim().toLowerCase();
          const showTitle = !same(section.heading) && !same(spec.title);
          if (section.heading) drawHeading(doc, section.heading, ensureSpace, chartBlockHeight(section.chart, showTitle));
          drawChart(doc, section.chart, ensureSpace, showTitle);
        } else {
          drawHeading(doc, section.heading, ensureSpace);
          if (section.text) drawBody(doc, section.text, ensureSpace);
        }
      }

      const pages = pageCount();
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        drawFooter(doc, i - range.start + 1, pages);
      }
    } catch (e) {
      failed = e instanceof Error ? e : new Error(String(e));
    }

    doc.on("end", () => {
      if (failed) return reject(failed);
      const buffer = Buffer.concat(chunks);
      if (buffer.length > maxBytes) {
        return reject(new Error(`ui.pdf: generated file is too large (max ${Math.round(maxBytes / 1024)} KB); use fewer rows or charts`));
      }
      const pages = (() => {
        // page count is no longer readable after end; it was captured before doc.end()
        return capturedPages;
      })();
      resolve({ buffer, pages });
    });

    let capturedPages = 1;
    try {
      capturedPages = pageCount();
    } catch {
      /* already failed */
    }
    doc.end();
  });
}


// ---------- Drawing ----------

const MARK_BRACES =
  "M25 16c-4.5 0-6.5 2.2-6.5 6.5v4c0 3.2-1.6 5.5-4.5 5.5 2.9 0 4.5 2.3 4.5 5.5v4c0 4.3 2 6.5 6.5 6.5" +
  "M39 16c4.5 0 6.5 2.2 6.5 6.5v4c0 3.2 1.6 5.5 4.5 5.5-2.9 0-4.5 2.3-4.5 5.5v4c0 4.3-2 6.5-6.5 6.5";

/** The Cogito mark (same artwork as app/icon.svg), drawn as vectors. */
function drawMark(doc: PDFKit.PDFDocument, x: number, y: number, size: number) {
  doc.save();
  doc.translate(x, y);
  doc.scale(size / 64);
  const g = doc.linearGradient(0, 0, 64, 64);
  g.stop(0, "#0A84FF").stop(1, "#5E5CE6");
  doc.roundedRect(0, 0, 64, 64, 15).fill(g);
  doc.path(MARK_BRACES).lineWidth(4.5).lineCap("round").lineJoin("round").strokeColor("#ffffff").stroke();
  doc.circle(32, 32, 4.5).fill("#ffffff");
  doc.restore();
}

function drawCover(doc: PDFKit.PDFDocument, title: string) {
  const left = doc.page.margins.left;
  const width = innerWidth(doc);
  const top = doc.page.margins.top;
  drawMark(doc, left, top, 22);
  doc.font(F.bold).fontSize(11).fillColor(INK).text(APP_NAME, left + 30, top + 1.5, { lineBreak: false });
  doc.font(F.regular).fontSize(8).fillColor(INK3).text(`by ${COMPANY_NAME}`, left + 30, top + 13.5, { lineBreak: false });
  const generated = new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
  doc.font(F.regular).fontSize(8).fillColor(INK3).text(`Generated ${generated}`, left, top + 8, { width, align: "right", lineBreak: false });
  const ruleY = top + 36;
  doc.moveTo(left, ruleY).lineTo(left + width, ruleY).strokeColor(RULE_SOFT).lineWidth(0.75).stroke();
  doc.font(F.bold).fontSize(24).fillColor(INK).text(title, left, ruleY + 24, { width, lineGap: 2 });
  const barY = doc.y + 8;
  doc.roundedRect(left, barY, 32, 3, 1.5).fill(ACCENT);
  doc.x = left;
  doc.y = barY + 14;
}

function drawHeading(doc: PDFKit.PDFDocument, heading: string, ensureSpace: (n: number) => void, keepWith = 0) {
  ensureSpace(44 + keepWith);
  doc.x = doc.page.margins.left;
  doc.moveDown(0.9);
  doc.font(F.bold).fontSize(13).fillColor(INK).text(heading, { width: innerWidth(doc), lineGap: 2 });
  doc.moveDown(0.45);
}

function drawBody(doc: PDFKit.PDFDocument, text: string, ensureSpace: (n: number) => void) {
  const width = innerWidth(doc);
  const tidy = tidyMoneyText(text);
  doc.x = doc.page.margins.left;
  doc.font(F.regular).fontSize(10.5);
  const height = doc.heightOfString(tidy, { width, lineGap: 3.5 });
  // If the block is taller than a page, let PDFKit wrap across pages; otherwise keep it together when possible.
  const pageRoom = doc.page.height - doc.page.margins.top - doc.page.margins.bottom - 24;
  if (height + 8 < pageRoom) ensureSpace(Math.min(height + 8, 80));
  doc.font(F.regular).fontSize(10.5).fillColor(INK2).text(tidy, { width, lineGap: 3.5, align: "left" });
  doc.moveDown(0.5);
}

function drawTable(
  doc: PDFKit.PDFDocument,
  table: { columns: string[]; rows: (string | number | null)[][] },
  ensureSpace: (n: number) => void,
) {
  const full = innerWidth(doc);
  const cols = table.columns.length;
  const numeric = table.columns.map((_, i) =>
    table.rows.some((r) => typeof r[i] === "number") && table.rows.every((r) => r[i] == null || typeof r[i] === "number"));
  const formats = table.columns.map((name, i) => columnFormat(table.rows.map((r) => r[i]), isMoneyKey(name)));
  const cells = table.rows.map((r) => r.map((v, i) => (v == null ? "" : typeof v === "number" ? formats[i](v) : String(v))));

  const pad = 10;
  const natural = table.columns.map((name, i) => {
    doc.font(F.medium).fontSize(8);
    let w = doc.widthOfString(name);
    doc.font(F.regular).fontSize(9);
    for (const row of cells.slice(0, 40)) w = Math.max(w, doc.widthOfString(row[i]));
    return Math.min(220, w) + pad * 2;
  });
  // Natural width, at least 60% of the page so short tables don't look lost, never wider than the page.
  const total = natural.reduce((a, b) => a + b, 0);
  const target = Math.min(full, Math.max(total, full * 0.6));
  let widths = natural;
  if (total > target) widths = natural.map((w) => (w / total) * target);
  else if (total < target) {
    const grow = numeric.some((n) => !n) ? numeric.map((n) => !n) : numeric.map(() => true);
    const growTotal = natural.reduce((a, w, i) => a + (grow[i] ? w : 0), 0);
    widths = natural.map((w, i) => (grow[i] ? w + ((target - total) * w) / growTotal : w));
  }
  const width = widths.reduce((a, b) => a + b, 0);
  const left = doc.page.margins.left;
  const rowH = 20;
  const headerH = 20;

  const drawHeader = () => {
    ensureSpace(headerH + rowH);
    const y = doc.y;
    doc.font(F.medium).fontSize(8).fillColor(INK3);
    let x = left;
    for (let i = 0; i < cols; i++) {
      doc.text(table.columns[i], x + pad, y + 6, {
        width: widths[i] - pad * 2, height: headerH - 6, ellipsis: true, lineBreak: false, align: numeric[i] ? "right" : "left",
      });
      x += widths[i];
    }
    doc.y = y + headerH;
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(INK).lineWidth(0.8).stroke();
  };

  drawHeader();
  cells.forEach((row, ri) => {
    if (doc.y + rowH > doc.page.height - doc.page.margins.bottom - 18) {
      ensureSpace(rowH + headerH);
      drawHeader();
    }
    const y = doc.y;
    let x = left;
    doc.font(F.regular).fontSize(9).fillColor(INK);
    for (let i = 0; i < cols; i++) {
      doc.text(row[i], x + pad, y + 6, {
        width: widths[i] - pad * 2, height: rowH - 6, ellipsis: true, lineBreak: false, align: numeric[i] ? "right" : "left", ...TNUM,
      });
      x += widths[i];
    }
    doc.y = y + rowH;
    const last = ri === cells.length - 1;
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(last ? RULE : RULE_SOFT).lineWidth(last ? 0.8 : 0.5).stroke();
  });
  doc.x = left;
  doc.moveDown(0.8);
}

function sliceCount(spec: ChartSpec) {
  const key = (spec.series ?? [spec.y!])[0];
  return spec.data.filter((r) => (num(r[key]) ?? 0) > 0).length;
}

function chartLayout(spec: ChartSpec) {
  const pieAsBars = spec.type === "pie" && sliceCount(spec) > MAX_PIE_SLICES;
  const donut = spec.type === "pie" && !pieAsBars;
  const horizontal = pieAsBars || wantsHorizontalBars(spec);
  const plotH = donut ? 170 : horizontal ? hbarHeight(spec) : 200;
  const noteH = spec.type === "pie" ? 16 : 0;
  return { pieAsBars, donut, horizontal, plotH, noteH };
}

const chartBlockHeight = (spec: ChartSpec, showTitle: boolean) => {
  const { plotH, noteH } = chartLayout(spec);
  return (showTitle ? 20 : 0) + plotH + noteH + 12;
};

function drawChart(doc: PDFKit.PDFDocument, spec: ChartSpec, ensureSpace: (n: number) => void, showTitle = true) {
  const width = innerWidth(doc);
  const left = doc.page.margins.left;
  const { pieAsBars, donut, horizontal, plotH, noteH } = chartLayout(spec);
  ensureSpace(chartBlockHeight(spec, showTitle));

  doc.x = left;
  if (showTitle) {
    doc.font(F.regular).fontSize(9.5).fillColor(INK2).text(spec.title, left, doc.y, { width });
    doc.moveDown(0.5);
  }
  const y0 = doc.y;
  if (donut) drawDonut(doc, spec, left, y0, width, plotH);
  else if (horizontal) drawHBar(doc, spec, left, y0, width, plotH, pieAsBars);
  else drawXY(doc, spec, left, y0, width, plotH);
  let y = y0 + plotH;
  if (spec.type === "pie") {
    const n = sliceCount(spec);
    doc.font(F.regular).fontSize(8).fillColor(INK3)
      .text(`Percentages are each item's share of the ${n} shown.`, left, y + 4, { width, lineBreak: false });
    y += noteH;
  }
  doc.x = left;
  doc.y = y + 12;
}

/** Same rule as the chat (Chart.tsx): long or many category names read better as horizontal bars than as tilted ticks. */
export function wantsHorizontalBars(spec: ChartSpec): boolean {
  if (spec.type !== "bar") return false;
  const longest = Math.max(0, ...spec.data.map((r) => String(r[spec.x] ?? "").length));
  return longest > 14 || (spec.data.length > 6 && longest > 8);
}

const HBAR_ROW = 22;
const hbarHeight = (spec: ChartSpec) => {
  const keys = spec.series ?? [spec.y!];
  const rowH = keys.length > 1 ? HBAR_ROW + (keys.length - 1) * 9 : HBAR_ROW;
  return spec.data.length * rowH + (keys.length > 1 ? 22 : 0);
};

/** Ranked horizontal bars: labels on the left, a soft track, the value (and share) at the bar end. Nothing overlaps. */
function drawHBar(doc: PDFKit.PDFDocument, spec: ChartSpec, left: number, top: number, width: number, height: number, withShare = false) {
  const keys = spec.series ?? [spec.y!];
  const rows = spec.type === "pie"
    ? [...spec.data].sort((a, b) => (num(b[keys[0]]) ?? 0) - (num(a[keys[0]]) ?? 0)).filter((r) => (num(r[keys[0]]) ?? 0) > 0)
    : spec.data;
  const fmt = keys.map((k) => columnFormat(rows.map((r) => r[k]), isMoneyKey(k)));
  const total = rows.reduce((a, r) => a + Math.max(0, num(r[keys[0]]) ?? 0), 0) || 1;
  const valueText = (row: (typeof rows)[number], ki: number) => {
    const v = num(row[keys[ki]]) ?? 0;
    return withShare ? `${fmt[ki](v)}  ·  ${pct(v / total)}` : fmt[ki](v);
  };

  doc.save();
  doc.font(F.regular).fontSize(9);
  const labels = rows.map((r) => String(r[spec.x] ?? ""));
  const labelW = Math.min(160, Math.max(40, ...labels.map((l) => doc.widthOfString(l)))) + 14;
  doc.fontSize(8.5);
  const valueW = Math.max(...rows.flatMap((r) => keys.map((_, ki) => doc.widthOfString(valueText(r, ki))))) + 10;
  const legendH = keys.length > 1 ? 22 : 0;
  const plot = { x: left + labelW, w: width - labelW - valueW };
  const rowH = (height - legendH) / Math.max(rows.length, 1);
  const barH = keys.length > 1 ? 7 : 9;
  const values = rows.flatMap((row) => keys.map((k) => num(row[k]))).filter((n): n is number => n != null);
  const max = Math.max(0, ...values) || 1;

  rows.forEach((row, i) => {
    const cy = top + (i + 0.5) * rowH;
    doc.font(F.regular).fontSize(9).fillColor(INK)
      .text(labels[i], left, cy - 4.5, { width: labelW - 14, align: "right", lineBreak: false, ellipsis: true });
    const groupH = keys.length * barH + (keys.length - 1) * 2;
    keys.forEach((k, ki) => {
      const v = Math.max(0, num(row[k]) ?? 0);
      const w = (v / max) * plot.w;
      const y = cy - groupH / 2 + ki * (barH + 2);
      if (keys.length === 1) doc.roundedRect(plot.x, y, plot.w, barH, barH / 2).fill(TRACK);
      if (w > 0) doc.roundedRect(plot.x, y, Math.max(w, barH), barH, barH / 2).fill(COLORS[ki % COLORS.length]);
      doc.font(F.regular).fontSize(8.5).fillColor(INK2)
        .text(valueText(row, ki), plot.x + plot.w + 8, y + barH / 2 - 4.5, { width: valueW, lineBreak: false, ...TNUM });
    });
  });
  if (keys.length > 1) drawLegend(doc, keys, plot.x, top + height - 12);
  doc.restore();
}

function drawLegend(doc: PDFKit.PDFDocument, keys: string[], x: number, y: number) {
  let lx = x;
  keys.forEach((k, i) => {
    doc.roundedRect(lx, y, 8, 8, 2).fill(COLORS[i % COLORS.length]);
    doc.font(F.regular).fontSize(8.5).fillColor(INK2).text(k, lx + 12, y, { lineBreak: false });
    lx += 12 + doc.widthOfString(k) + 16;
  });
}

function drawXY(doc: PDFKit.PDFDocument, spec: ChartSpec, left: number, top: number, width: number, height: number) {
  const keys = spec.series ?? [spec.y!];
  const money = keys.every(isMoneyKey);
  const rotate = spec.data.length > 8;
  const legendH = keys.length > 1 ? 22 : 0;
  // Tilted labels end at their tick and run down-left, so they need more room below the plot.
  const pad = { left: 50, right: 8, top: 8, bottom: (rotate ? 52 : 28) + legendH };
  const plot = { x: left + pad.left, y: top + pad.top, w: width - pad.left - pad.right, h: height - pad.top - pad.bottom };
  const rows = spec.data;
  const values = rows.flatMap((row) => keys.map((k) => num(row[k]))).filter((n): n is number => n != null);
  const niceMax = niceCeil(Math.max(0, ...values, 1));
  const tick = (v: number) => (money ? "$" : "") + v.toLocaleString("en-US", { maximumFractionDigits: niceMax < 10 ? 1 : 0 });

  doc.save();
  const ticks = 4;
  doc.font(F.regular).fontSize(7.5).fillColor(INK3);
  for (let i = 0; i <= ticks; i++) {
    const t = i / ticks;
    const y = plot.y + plot.h * (1 - t);
    doc.moveTo(plot.x, y).lineTo(plot.x + plot.w, y).strokeColor(i === 0 ? RULE : RULE_SOFT).lineWidth(i === 0 ? 0.8 : 0.5).stroke();
    doc.text(tick(niceMax * t), left, y - 4, { width: pad.left - 8, align: "right", lineBreak: false, ...TNUM });
  }

  const n = rows.length;
  if (spec.type === "bar") {
    const groupW = plot.w / Math.max(n, 1);
    const barW = Math.min(26, (groupW * 0.64) / keys.length);
    const gap = keys.length > 1 ? 2 : 0;
    rows.forEach((row, i) => {
      keys.forEach((k, ki) => {
        const v = num(row[k]) ?? 0;
        const h = (Math.max(0, v) / niceMax) * plot.h;
        const x = plot.x + i * groupW + (groupW - keys.length * barW - (keys.length - 1) * gap) / 2 + ki * (barW + gap);
        topRoundedRect(doc, x, plot.y + plot.h - h, barW, Math.max(h, 0.5), Math.min(3, barW / 2), COLORS[ki % COLORS.length]);
      });
    });
  } else {
    const xs = rows.map((_, i) => plot.x + (n === 1 ? plot.w / 2 : (i / (n - 1)) * plot.w));
    keys.forEach((k, ki) => {
      const pts = rows.map((row, i) => ({ x: xs[i], y: plot.y + plot.h - (Math.max(0, num(row[k]) ?? 0) / niceMax) * plot.h }));
      if (spec.type === "area" && pts.length) {
        doc.save();
        doc.moveTo(pts[0].x, plot.y + plot.h);
        pts.forEach((p) => doc.lineTo(p.x, p.y));
        doc.lineTo(pts[pts.length - 1].x, plot.y + plot.h);
        doc.closePath().fillColor(COLORS[ki % COLORS.length]).fillOpacity(0.14).fill();
        doc.restore();
      }
      doc.save();
      doc.lineWidth(1.8).lineJoin("round").lineCap("round").strokeColor(COLORS[ki % COLORS.length]);
      pts.forEach((p, i) => (i === 0 ? doc.moveTo(p.x, p.y) : doc.lineTo(p.x, p.y)));
      doc.stroke();
      doc.restore();
    });
  }

  const step = n <= 12 ? 1 : Math.ceil(n / 8);
  doc.font(F.regular).fontSize(7.5).fillColor(INK3);
  rows.forEach((row, i) => {
    if (i % step !== 0 && i !== n - 1) return;
    const label = String(row[spec.x] ?? "");
    const cx = spec.type === "bar"
      ? plot.x + (i + 0.5) * (plot.w / Math.max(n, 1))
      : plot.x + (n === 1 ? plot.w / 2 : (i / (n - 1)) * plot.w);
    if (rotate) {
      // Right-aligned so the END of the label sits under its tick and the text runs down-left, clear of the plot.
      doc.save();
      doc.translate(cx, plot.y + plot.h + 6);
      doc.rotate(-35);
      doc.text(label, -62, -3, { width: 60, align: "right", lineBreak: false, ellipsis: true });
      doc.restore();
    } else {
      doc.text(label, cx - 40, plot.y + plot.h + 7, { width: 80, align: "center", lineBreak: false, ellipsis: true });
    }
  });
  if (keys.length > 1) drawLegend(doc, keys, plot.x, top + height - 12);
  doc.restore();
}

/** Donut for a few slices: real ring segments (no painted-over centre), the total in the middle, a value + share legend. */
function drawDonut(doc: PDFKit.PDFDocument, spec: ChartSpec, left: number, top: number, width: number, height: number) {
  const key = (spec.series ?? [spec.y!])[0];
  const slices = spec.data
    .map((row) => ({ label: String(row[spec.x] ?? ""), value: Math.max(0, num(row[key]) ?? 0) }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
  const fmt = columnFormat(slices.map((s) => s.value), isMoneyKey(key));
  const total = slices.reduce((a, s) => a + s.value, 0) || 1;
  const r1 = Math.min(height / 2 - 4, 80);
  const r0 = r1 * 0.62;
  const cx = left + r1 + 24;
  const cy = top + height / 2;

  let a0 = -Math.PI / 2;
  slices.forEach((s, i) => {
    const a1 = a0 + (s.value / total) * Math.PI * 2;
    doc.save();
    ringSegment(doc, cx, cy, r0, r1, a0, a1);
    doc.lineWidth(1.5).fillColor(COLORS[i % COLORS.length]).strokeColor(PAPER).fillAndStroke();
    doc.restore();
    a0 = a1;
  });
  doc.font(F.bold).fontSize(12).fillColor(INK).text(fmt(total), cx - r0, cy - 9, { width: r0 * 2, align: "center", lineBreak: false });
  doc.font(F.regular).fontSize(7.5).fillColor(INK3).text("total", cx - r0, cy + 6, { width: r0 * 2, align: "center", lineBreak: false });

  const lx = cx + r1 + 40;
  const lw = left + width - lx;
  let ly = cy - (slices.length * 22) / 2 + 4;
  slices.forEach((s, i) => {
    doc.roundedRect(lx, ly + 1, 9, 9, 2.5).fill(COLORS[i % COLORS.length]);
    doc.font(F.regular).fontSize(9.5).fillColor(INK).text(s.label, lx + 16, ly, { width: lw - 150, lineBreak: false, ellipsis: true });
    doc.font(F.regular).fontSize(9.5).fillColor(INK2).text(fmt(s.value), lx + lw - 130, ly, { width: 84, align: "right", lineBreak: false, ...TNUM });
    doc.font(F.bold).fontSize(9.5).fillColor(INK).text(pct(s.value / total), lx + lw - 40, ly, { width: 40, align: "right", lineBreak: false });
    ly += 22;
  });
}

/** Annular sector from angle a0 to a1, built from cubic Béziers (PDFKit's arc() starts a new subpath, which broke pies). */
function ringSegment(doc: PDFKit.PDFDocument, cx: number, cy: number, r0: number, r1: number, a0: number, a1: number) {
  const pt = (r: number, a: number): [number, number] => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  doc.moveTo(...pt(r1, a0));
  arcTo(doc, cx, cy, r1, a0, a1);
  doc.lineTo(...pt(r0, a1));
  arcTo(doc, cx, cy, r0, a1, a0);
  doc.closePath();
}

function arcTo(doc: PDFKit.PDFDocument, cx: number, cy: number, r: number, a0: number, a1: number) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
  const step = (a1 - a0) / n;
  const k = (4 / 3) * Math.tan(step / 4);
  for (let i = 0; i < n; i++) {
    const a = a0 + i * step;
    const b = a + step;
    const [x0, y0] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    const [x3, y3] = [cx + r * Math.cos(b), cy + r * Math.sin(b)];
    doc.bezierCurveTo(
      x0 - k * r * Math.sin(a), y0 + k * r * Math.cos(a),
      x3 + k * r * Math.sin(b), y3 - k * r * Math.cos(b),
      x3, y3,
    );
  }
}

function drawFooter(doc: PDFKit.PDFDocument, page: number, pages: number) {
  const left = doc.page.margins.left;
  const width = innerWidth(doc);
  const y = doc.page.height - 38;
  // Footer lives in the bottom margin; disable auto-paging so the text does not create empty pages.
  const margins = doc.page.margins;
  doc.page.margins = { top: 0, left: margins.left, right: margins.right, bottom: 0 };
  doc.save();
  doc.moveTo(left, y).lineTo(left + width, y).strokeColor(RULE_SOFT).lineWidth(0.75).stroke();
  drawMark(doc, left, y + 8, 10);
  doc.font(F.regular).fontSize(8).fillColor(INK3);
  doc.text(`${APP_NAME} by ${COMPANY_NAME}  ·  ${APP_TAGLINE}`, left + 15, y + 9.5, { width: width - 90, lineBreak: false, ellipsis: true });
  doc.text(`Page ${page} of ${pages}`, left, y + 9.5, { width, align: "right", lineBreak: false });
  doc.restore();
  doc.page.margins = margins;
}

function topRoundedRect(doc: PDFKit.PDFDocument, x: number, y: number, w: number, h: number, r: number, color: string) {
  const rr = Math.min(r, w / 2, h / 2);
  doc.save();
  doc.moveTo(x, y + h).lineTo(x, y + rr);
  if (rr > 0) doc.quadraticCurveTo(x, y, x + rr, y);
  doc.lineTo(x + w - rr, y);
  if (rr > 0) doc.quadraticCurveTo(x + w, y, x + w, y + rr);
  doc.lineTo(x + w, y + h).closePath().fillColor(color).fill();
  doc.restore();
}

function innerWidth(doc: PDFKit.PDFDocument) {
  return doc.page.width - doc.page.margins.left - doc.page.margins.right;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// ---------- Number formatting ----------

/** Column or series names that hold money. Counts and quantities never do, even when they say "sales". */
export function isMoneyKey(name: string): boolean {
  if (/\b(count|qty|quantity|number|units)\b|#/i.test(name)) return false;
  return /usd|\$|revenue|sales|price|cost|spend|spent|income|profit|amount|earnings|turnover/i.test(name);
}

/** One format per column: thousands separators, $ for money, and 2 decimals for every value if any has cents. */
export function columnFormat(values: unknown[], money: boolean): (v: number) => string {
  const nums = values.map(num).filter((n): n is number => n != null);
  const decimals = nums.some((n) => !Number.isInteger(n)) ? 2 : 0;
  return (v: number) => {
    const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    return `${v < 0 ? "-" : ""}${money ? "$" : ""}${s}`;
  };
}

/** Writes dollar amounts in prose the same way as in tables: "$2002.5" becomes "$2,002.50". */
export function tidyMoneyText(text: string): string {
  return text.replace(/\$(\d[\d,]*)(\.\d+)?(?![\d.]*\d)/g, (_, int: string, frac?: string) => {
    const n = Number(int.replace(/,/g, "") + (frac ?? ""));
    if (!Number.isFinite(n)) return _;
    const d = frac ? 2 : 0;
    return "$" + n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  });
}

function pct(share: number): string {
  const p = share * 100;
  return `${p >= 10 || p === 0 ? p.toFixed(0) : p.toFixed(1)}%`;
}

function niceCeil(n: number): number {
  if (n <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(n)));
  const m = n / exp;
  const nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  return nice * exp;
}
