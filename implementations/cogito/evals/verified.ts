// Verified precision: of the answers Cogito badges Verified, how many are right. Reads the committed BIRD results
// (no model calls) and writes evals/results/verified.json and verified.md.
//   npx tsx evals/verified.ts
import fs from "node:fs";
import path from "node:path";
import { wilson } from "./lib/stats";

const RESULTS = path.join(process.cwd(), "evals", "results");

/** Each run's results folder. Earlier runs are kept in run4/ and run5/; the latest run's files are in the folder itself. */
const RUNS: { id: string; label: string; dir: string; files?: string[] }[] = [
  { id: "run4", label: "Run 4 (first full run)", dir: path.join(RESULTS, "run4") },
  { id: "run5", label: "Run 5 (exact-columns rules)", dir: path.join(RESULTS, "run5") },
  { id: "run6", label: "Run 6 (last step writes the answer)", dir: RESULTS, files: ["slice-cogito.jsonl"] },
];

/** Result files from modes that keep the Inner Door, so their answers carry a badge. */
const FILES = [
  { file: "all-cogito.jsonl", label: "Headline, full Cogito (500 questions)" },
  { file: "slice-cogito.jsonl", label: "Slice, full Cogito (100 questions x 3)" },
  { file: "slice-cogito-no-outer.jsonl", label: "Slice, without the Outer Door" },
  { file: "slice-cogito-no-typecheck.jsonl", label: "Slice, without the type check" },
];

type Row = { badge?: string; correctEx?: boolean; correctValues?: boolean; error?: string };
type Cell = { n: number; ex: number; prose: number };
export type BadgeStats = { badge: string; n: number; share: number; exAccuracy: number; proseAccuracy: number };
export type FileStats = {
  run: string; file: string; answers: number;
  verified: { n: number; share: number; exPrecision: number; exCi: [number, number]; prosePrecision: number; proseCi: [number, number] };
  notVerified: { n: number; exAccuracy: number; proseAccuracy: number };
  badges: BadgeStats[];
};

export const isVerified = (badge?: string) => !!badge && badge.startsWith("Verified");

export function verifiedStats(run: string, file: string, rows: Row[]): FileStats {
  const graded = rows.filter((r) => !r.error);
  const by = new Map<string, Cell>();
  const add = (k: string, r: Row) => {
    const c = by.get(k) ?? { n: 0, ex: 0, prose: 0 };
    c.n++; if (r.correctEx) c.ex++; if (r.correctValues) c.prose++;
    by.set(k, c);
  };
  const v: Cell = { n: 0, ex: 0, prose: 0 }, nv: Cell = { n: 0, ex: 0, prose: 0 };
  for (const r of graded) {
    add(r.badge ?? "No badge", r);
    const c = isVerified(r.badge) ? v : nv;
    c.n++; if (r.correctEx) c.ex++; if (r.correctValues) c.prose++;
  }
  const rate = (k: number, n: number) => (n ? k / n : 0);
  return {
    run, file, answers: graded.length,
    verified: { n: v.n, share: rate(v.n, graded.length), exPrecision: rate(v.ex, v.n), exCi: wilson(v.ex, v.n), prosePrecision: rate(v.prose, v.n), proseCi: wilson(v.prose, v.n) },
    notVerified: { n: nv.n, exAccuracy: rate(nv.ex, nv.n), proseAccuracy: rate(nv.prose, nv.n) },
    badges: [...by.entries()].sort((a, b) => b[1].n - a[1].n)
      .map(([badge, c]) => ({ badge, n: c.n, share: rate(c.n, graded.length), exAccuracy: rate(c.ex, c.n), proseAccuracy: rate(c.prose, c.n) })),
  };
}

function read(dir: string, name: string): Row[] {
  const f = path.join(dir, name);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row) : [];
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ci = ([lo, hi]: [number, number]) => `${pct(lo)}–${pct(hi)}`;

if (process.argv[1]?.endsWith("verified.ts")) {
  const stats: FileStats[] = [];
  const md = [
    "# Verified precision",
    "",
    "Badge coverage is the share of answers that Cogito badges Verified. Verified precision is the share of those badged answers that are right. Both come from the committed BIRD results, with no new model calls. \"Execution accuracy\" is BIRD's official exact-result match; \"values in prose\" checks that every gold value appears in the written answer. Answers that ended in an error are left out. Both Verified badges (Internal and Upload-Assisted) count.",
    "",
    "## Badge coverage and Verified precision",
    "",
    "| Run | Results | Answers | Badge coverage (badged Verified) | Verified precision, execution accuracy (95% CI) | Verified precision, values in prose (95% CI) | Right without the badge (execution / prose) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  const badgeMd: string[] = [];
  for (const run of RUNS) {
    for (const f of FILES) {
      if (run.files && !run.files.includes(f.file)) continue;
      const rows = read(run.dir, f.file);
      if (!rows.length) continue;
      const s = verifiedStats(run.id, f.file, rows);
      stats.push(s);
      md.push(`| ${run.label} | ${f.label} | ${s.answers} | ${s.verified.n} (${pct(s.verified.share)}) | ${pct(s.verified.exPrecision)} (${ci(s.verified.exCi)}) | ${pct(s.verified.prosePrecision)} (${ci(s.verified.proseCi)}) | ${pct(s.notVerified.exAccuracy)} / ${pct(s.notVerified.proseAccuracy)} |`);
      if (f.file === "all-cogito.jsonl") {
        badgeMd.push("", `### ${run.label}: headline, by badge`, "", "| Badge | Answers | Share | Execution accuracy | Values in prose |", "| --- | --- | --- | --- | --- |");
        for (const b of s.badges) badgeMd.push(`| ${b.badge} | ${b.n} | ${pct(b.share)} | ${pct(b.exAccuracy)} | ${pct(b.proseAccuracy)} |`);
      }
    }
  }
  md.push("", "## Every badge", ...badgeMd, "");
  fs.writeFileSync(path.join(RESULTS, "verified.json"), JSON.stringify(stats, null, 1) + "\n");
  fs.writeFileSync(path.join(RESULTS, "verified.md"), md.join("\n"));
  console.log(md.join("\n"));
}
