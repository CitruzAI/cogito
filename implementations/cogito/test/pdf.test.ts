import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { MAX_PDF_SECTIONS, parsePdf, PDF_TTL_MS } from "../lib/bindings";
import { buildPdf, clearPdfStore, filenameFromTitle, getPdf, isPdfId, putPdf } from "../lib/pdf";
import { GET as getPdfRoute } from "../app/api/pdf/[id]/route";
import { pdfText } from "./pdf-text";
import { authConfig, createSessionToken, SESSION_COOKIE } from "../lib/auth";
import { proxy } from "../proxy";

test.afterEach(() => clearPdfStore());



const barData = [
  { name: "Iron Maiden", sales: 138.6 },
  { name: "U2", sales: 105.93 },
  { name: "Metallica", sales: 90.09 },
];

function sampleSpec() {
  return parsePdf({
    title: "Top artists by sales",
    sections: [
      { heading: "Summary", text: "Iron Maiden leads the catalogue, followed by U2 and Metallica." },
      { heading: "Results", table: { columns: ["Artist", "Sales"], rows: barData.map((r) => [r.name, r.sales]) } },
      { chart: { type: "bar", title: "Top artists", data: barData, x: "name", y: "sales" } },
    ],
  });
}

test("parsePdf accepts a valid spec and rejects bad ones", () => {
  const ok = parsePdf({ title: "Report", sections: [{ heading: "Intro", text: "Hello" }] });
  assert.equal(ok.title, "Report");
  assert.equal(parsePdf({ title: "T", sections: [{ table: { columns: ["A"], rows: [["x"]] } }] }).sections.length, 1);
  assert.throws(() => parsePdf({ title: "", sections: [{ heading: "x" }] }), /ui\.pdf:.*title/);
  assert.throws(() => parsePdf({ title: "T", sections: [] }), /ui\.pdf:.*sections/);
  assert.throws(
    () => parsePdf({ title: "T", sections: [{ table: { columns: ["A", "B"], rows: [[1]] } }] }),
    /one cell per column/,
  );
  assert.throws(
    () => parsePdf({ title: "T", sections: [{ chart: { type: "bar", title: "x", data: [{ a: "k" }], x: "a", y: "a" } }] }),
    /numeric/,
  );
  const tooMany = Array.from({ length: MAX_PDF_SECTIONS + 1 }, (_, i) => ({ heading: `S${i}`, text: "x" }));
  assert.throws(() => parsePdf({ title: "T", sections: tooMany }), /sections/);
});

test("buildPdf returns valid PDF bytes with title, table, and charts", async () => {
  const { buffer, pages } = await buildPdf(sampleSpec());
  assert.equal(buffer.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.match(buffer.toString("latin1"), /%%EOF/);
  const body = pdfText(buffer);
  assert.match(body, /Top artists by sales/);
  assert.match(body, /Iron Maiden/);
  assert.match(body, /Summary/);
  assert.equal(pages, 1);
  assert.ok(buffer.length > 1000);
  assert.ok(buffer.length < 1_500_000);
});

test("buildPdf draws line, area and pie charts", async () => {
  const data = [
    { month: "Jan", high: 12, low: 4 },
    { month: "Feb", high: 14, low: 5 },
    { month: "Mar", high: 18, low: 8 },
  ];
  const pie = [
    { genre: "Rock", revenue: 826 },
    { genre: "Latin", revenue: 382 },
    { genre: "Metal", revenue: 261 },
  ];
  const { buffer, pages } = await buildPdf(parsePdf({
    title: "Chart suite",
    sections: [
      { chart: { type: "line", title: "Temps", data, x: "month", series: ["high", "low"] } },
      { chart: { type: "area", title: "Temps area", data, x: "month", series: ["high", "low"] } },
      { chart: { type: "pie", title: "Revenue share", data: pie, x: "genre", y: "revenue" } },
    ],
  }));
  assert.equal(buffer.subarray(0, 5).toString("latin1"), "%PDF-");
  const body = pdfText(buffer);
  assert.match(body, /Chart suite/);
  assert.match(body, /Revenue share/);
  assert.ok(pages >= 1 && pages <= 10);
});

test("buildPdf enforces the page limit", async () => {
  const rows = Array.from({ length: 80 }, (_, i) => [`Row ${i + 1}`, i + 1]);
  const spec = parsePdf({
    title: "Long table",
    sections: [{ heading: "All rows", table: { columns: ["Name", "N"], rows } }],
  });
  await assert.rejects(() => buildPdf(spec, { maxPages: 1 }), /exceed 1 pages/);
});

test("buildPdf enforces the byte limit", async () => {
  const spec = sampleSpec();
  await assert.rejects(() => buildPdf(spec, { maxBytes: 200 }), /too large/);
});

test("filenameFromTitle sanitizes and put/get/expiry work", () => {
  assert.equal(filenameFromTitle("Top 10 Artists!"), "top-10-artists.pdf");
  assert.equal(filenameFromTitle("São Paulo sales"), "sao-paulo-sales.pdf");
  assert.equal(filenameFromTitle("@@@"), "report.pdf");
  assert.equal(isPdfId("ab".repeat(16)), true);
  assert.equal(isPdfId("nope"), false);
  assert.equal(isPdfId("../etc/passwd"), false);

  const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
  const ref = putPdf("Top artists", 2, bytes, 1_000, 100);
  assert.equal(ref.pages, 2);
  assert.equal(ref.bytes, bytes.length);
  assert.equal(ref.url, `/api/pdf/${ref.id}`);
  assert.equal(ref.filename, "top-artists.pdf");
  assert.ok(isPdfId(ref.id));
  assert.equal(getPdf(ref.id, 1_050)?.title, "Top artists");
  assert.equal(getPdf(ref.id, 1_101), null);
  assert.equal(getPdf("0".repeat(32), 1_000), null);
});

const SECRET = "s".repeat(48);
const PASSWORD = "correct horse battery staple";
function withEnv(env: Record<string, string | undefined>, fn: () => unknown): Promise<void> {
  const saved = { APP_PASSWORD: process.env.APP_PASSWORD, SESSION_SECRET: process.env.SESSION_SECRET };
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  return Promise.resolve(fn()).then(() => undefined).finally(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
}
const configured = (fn: () => unknown) => withEnv({ APP_PASSWORD: PASSWORD, SESSION_SECRET: SECRET }, fn);
const req = (path: string, init: { cookie?: string } = {}) =>
  new NextRequest(`https://app.test${path}`, {
    headers: init.cookie ? { cookie: `${SESSION_COOKIE}=${init.cookie}` } : {},
  });

test("proxy: /api/pdf is fail-closed and cookie-gated", () =>
  withEnv({ APP_PASSWORD: undefined, SESSION_SECRET: undefined }, () => {
    assert.equal(proxy(req("/api/pdf/" + "a".repeat(32))).status, 503);
  }).then(() => configured(() => {
    const id = "a".repeat(32);
    assert.equal(proxy(req(`/api/pdf/${id}`)).status, 401);
    const cookie = createSessionToken(SECRET);
    assert.equal(proxy(req(`/api/pdf/${id}`, { cookie })).headers.get("x-middleware-next"), "1");
    assert.ok(authConfig({ APP_PASSWORD: PASSWORD, SESSION_SECRET: SECRET }));
    assert.equal(PDF_TTL_MS, 30 * 60 * 1000);
  })));

test("GET /api/pdf/[id]: 404 for missing or bad ids, 200 for a stored file", async () => {
  const missing = await getPdfRoute(req("/api/pdf/" + "a".repeat(32)), { params: Promise.resolve({ id: "a".repeat(32) }) });
  assert.equal(missing.status, 404);
  const bad = await getPdfRoute(req("/api/pdf/../secrets"), { params: Promise.resolve({ id: "../secrets" }) });
  assert.equal(bad.status, 404);

  const { buffer, pages } = await buildPdf(sampleSpec());
  const ref = putPdf(sampleSpec().title, pages, buffer);
  const ok = await getPdfRoute(req(ref.url), { params: Promise.resolve({ id: ref.id }) });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "application/pdf");
  assert.match(ok.headers.get("content-disposition") ?? "", /attachment; filename="top-artists-by-sales\.pdf"/);
  assert.equal(ok.headers.get("cache-control"), "private, no-store");
  assert.equal((await ok.arrayBuffer()).byteLength, buffer.length);
});
