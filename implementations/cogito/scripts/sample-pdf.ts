// Renders a sample report (the "top 8 genres" one from the chat) to check the PDF design locally:
//   npx tsx scripts/sample-pdf.ts out.pdf
import { writeFileSync } from "node:fs";
import { parsePdf } from "../lib/bindings";
import { buildPdf } from "../lib/pdf";

const genres = [
  { genre: "Rock", revenue: 826.65 }, { genre: "Latin", revenue: 382.14 }, { genre: "Metal", revenue: 261.36 },
  { genre: "Alternative & Punk", revenue: 241.56 }, { genre: "TV Shows", revenue: 93.53 }, { genre: "Jazz", revenue: 79.2 },
  { genre: "Blues", revenue: 60.39 }, { genre: "Drama", revenue: 57.71 },
];
const spec = parsePdf({
  title: "Top 8 Genres by Revenue",
  sections: [
    { heading: "Summary", text: "The top 8 genres account for $2002.54 of the store's total revenue of $2328.6. Rock leads with $826.65 — 35.5% of total revenue." },
    { heading: "Revenue by Genre", table: { columns: ["Genre", "Revenue (USD)"], rows: genres.map((g) => [g.genre, g.revenue]) } },
    { heading: "Share of Revenue", chart: { type: "pie", title: "Top 8 Genres by Revenue", data: genres, x: "genre", y: "revenue" } },
    { heading: "Top 4 at a glance", chart: { type: "pie", title: "Top 4 genres", data: genres.slice(0, 4), x: "genre", y: "revenue" } },
  ],
});
const out = process.argv[2] ?? "sample-report.pdf";
buildPdf(spec).then(({ buffer, pages }) => {
  writeFileSync(out, buffer);
  console.log(`${out}: ${pages} page(s), ${buffer.length} bytes`);
});
