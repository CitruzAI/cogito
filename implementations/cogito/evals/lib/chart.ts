// A dependency-free SVG chart for the results doc: accuracy with 95% intervals (left axis) and cost per correct
// answer (labels), one bar per mode, headline modes first, then the ablations.
import type { Summary } from "./stats";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function renderChart(headline: Summary[], ablation: Summary[], label: Record<string, string>): string {
  const groups: { title: string; bars: Summary[] }[] = [
    { title: "BIRD mini-dev, all questions", bars: headline },
    { title: "Fixed 100-question slice", bars: ablation },
  ].filter((g) => g.bars.length);
  const barW = 46, gap = 14, groupGap = 60, left = 56, top = 60, h = 260, bottom = 170, minGroup = 240;
  const groupW = (g: { bars: Summary[] }) => Math.max(minGroup, g.bars.length * (barW + gap));
  const width = Math.max(720, left + groups.reduce((w, g) => w + groupW(g), 0) + groupGap * (groups.length - 1) + 160);
  const height = top + h + bottom;
  const y = (v: number) => top + h - v * h;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="12">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="${left}" y="26" font-size="15" font-weight="600" fill="#111">Accuracy (bars, 95% CI) and cost per correct answer</text>`,
  ];
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    out.push(`<line x1="${left}" x2="${width - 20}" y1="${y(t)}" y2="${y(t)}" stroke="#e5e7eb"/>`);
    out.push(`<text x="${left - 8}" y="${y(t) + 4}" text-anchor="end" fill="#6b7280">${Math.round(t * 100)}%</text>`);
  }
  let x = left + 10;
  for (const g of groups) {
    const gx = x;
    x += (groupW(g) - g.bars.length * (barW + gap)) / 2;
    for (const s of g.bars) {
      const color = s.mode === "cogito" ? "#2563eb" : s.mode === "frontier" ? "#9333ea" : s.mode === "plain" ? "#f59e0b" : "#64748b";
      out.push(`<rect x="${x}" y="${y(s.accuracy)}" width="${barW}" height="${h * s.accuracy}" fill="${color}" rx="3"/>`);
      const [lo, hi] = s.accuracyCi95;
      out.push(`<line x1="${x + barW / 2}" x2="${x + barW / 2}" y1="${y(hi)}" y2="${y(lo)}" stroke="#111" stroke-width="1.2"/>`);
      out.push(`<text x="${x + barW / 2}" y="${y(hi) - 6}" text-anchor="middle" fill="#111" font-weight="600">${(s.accuracy * 100).toFixed(0)}%</text>`);
      const cost = s.costPerCorrect == null ? "n/a" : `$${s.costPerCorrect.toFixed(4)}`;
      out.push(`<text transform="translate(${x + barW / 2},${top + h + 12}) rotate(40)" fill="#374151">${esc(label[s.mode] ?? s.mode)}</text>`);
      out.push(`<text x="${x + barW / 2}" y="${top + h - 6}" text-anchor="middle" fill="#ffffff" font-size="10">${cost}</text>`);
      x += barW + gap;
    }
    out.push(`<text x="${gx + groupW(g) / 2}" y="${top - 14}" text-anchor="middle" fill="#374151" font-weight="600">${esc(g.title)}</text>`);
    x = gx + groupW(g) + groupGap;
  }
  out.push(`<text x="${left}" y="${height - 10}" fill="#6b7280" font-size="11">Labels inside bars: cost per correct answer (OpenRouter-reported).</text>`);
  out.push("</svg>");
  return out.join("\n");
}
