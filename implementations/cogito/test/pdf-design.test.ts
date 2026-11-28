import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePdf } from "../lib/bindings";
import { buildPdf, columnFormat, isMoneyKey, tidyMoneyText, MAX_PIE_SLICES } from "../lib/pdf";
import { pdfText } from "./pdf-text";

const genres = [
  { genre: "Rock", revenue: 826.65 }, { genre: "Latin", revenue: 382.14 }, { genre: "Metal", revenue: 261.36 },
  { genre: "Alternative & Punk", revenue: 241.56 }, { genre: "TV Shows", revenue: 93.53 }, { genre: "Jazz", revenue: 79.2 },
];

test("money columns get $, thousands separators and the same 2 decimals on every row", () => {
  const f = columnFormat([826.65, 79.2, 2002.54], true);
  assert.equal(f(79.2), "$79.20");
  assert.equal(f(2002.54), "$2,002.54");
  assert.equal(f(-5), "-$5.00");
  assert.equal(columnFormat([3, 12, 1500], false)(1500), "1,500");
});

test("money detection: revenue/price/USD yes, counts and quantities no", () => {
  for (const k of ["Revenue (USD)", "revenue", "Total sales", "Unit price", "$ spent"]) assert.ok(isMoneyKey(k), k);
  for (const k of ["Tracks", "Sales count", "Quantity", "# of invoices", "Genre"]) assert.ok(!isMoneyKey(k), k);
});

test("dollar amounts in prose are tidied to match the tables", () => {
  assert.equal(
    tidyMoneyText("The top 8 account for $2002.54 of $2328.6. Rock leads with $826.65."),
    "The top 8 account for $2,002.54 of $2,328.60. Rock leads with $826.65.",
  );
  assert.equal(tidyMoneyText("about $5 each, $1,200 total"), "about $5 each, $1,200 total");
});

test("report embeds Inter, carries the Cogito brand and no old name", async () => {
  const spec = parsePdf({
    title: "Top genres",
    sections: [
      { heading: "Summary", text: "Rock leads." },
      { heading: "Revenue", table: { columns: ["Genre", "Revenue (USD)"], rows: genres.map((g) => [g.genre, g.revenue]) } },
      { heading: "Share", chart: { type: "pie", title: "Top genres", data: genres, x: "genre", y: "revenue" } },
      { chart: { type: "pie", title: "Top 3", data: genres.slice(0, 3), x: "genre", y: "revenue" } },
    ],
  });
  const { buffer, pages } = await buildPdf(spec);
  const raw = buffer.toString("latin1");
  assert.match(raw, /\/BaseFont \/[A-Z]{6}\+Inter-Regular/, "Inter is embedded (subset)");
  assert.match(raw, /FontName \/[A-Z]{6}\+Inter-SemiBold/, "semibold for headings");
  assert.doesNotMatch(raw, /CODE-MODE|Code-mode/);
  assert.ok(pages >= 1 && pages <= 3);
  assert.ok(genres.length > MAX_PIE_SLICES, "the first pie is drawn as ranked bars");
  const text = pdfText(buffer);
  assert.match(text, /Cogito/);
  assert.match(text, /by Citruz AI/);
  assert.match(text, /\$79\.20/, "money cells use 2 decimals");
  assert.match(text, /\$826\.65 {2}· {2}44%/, "ranked bars show value and share");
  assert.match(text, /share of the 6 shown/, "share basis is labelled");
  assert.match(text, /share of the 3 shown/);
  assert.doesNotMatch(text, /pie chart/, "no stray chart-type kicker");
  assert.equal((text.match(/Top genres/g) ?? []).length, 1, "chart title equal to the report title isn't repeated");
});
