// The Inner Door's unit check: a deterministic pass, with no model call, over the units, scales and periods a
// draft answer writes, against what the code results say (lib/units.ts). It runs before the decision model, and a
// mismatch it finds is handled like any other: one correction, then fail closed.
//   - Scale words: "275 thousand" when the result is 275 (and nothing marks it as thousands).
//   - Percent and per thousand: "0.0657%" when the result is a ratio of 0.0657, "45.5 per thousand" when it's a percent.
//   - Currency: "€120" when the result is in USD.
//   - Periods: "per year" or "monthly" in the draft that neither the question, the code, nor any result's period supports.
// It only flags what the evidence contradicts. A number it can't tie to a result is left to the decision model.
import type { ChamberAttempt, RecordedCall } from "../chamber/chamber";
import { isMeasure, type Period, type UnitMeta } from "../units";

export type UnitEvidence = { value: number; key?: string; meta?: UnitMeta };

/** Every number in the code results, with the key it sat under and any unit metadata (measures and db.query units). */
export function collectEvidence(stdouts: string[], calls: RecordedCall[]): UnitEvidence[] {
  const out: UnitEvidence[] = [];
  const walk = (v: unknown, key?: string, units?: Record<string, UnitMeta>) => {
    if (typeof v === "number") { out.push({ value: v, key, ...(key && units?.[key] ? { meta: units[key] } : {}) }); return; }
    if (isMeasure(v)) { const { value, $measure: _m, ...meta } = v; out.push({ value, key, meta }); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, key, units); return; }
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const u = (o.units && typeof o.units === "object" ? o.units : units) as Record<string, UnitMeta> | undefined;
      for (const [k, x] of Object.entries(o)) if (k !== "units") walk(x, k, u);
    }
  };
  for (const s of stdouts) for (const line of s.split("\n")) { try { walk(JSON.parse(line)); } catch { /* not JSON */ } }
  for (const c of calls) walk(c.response);
  return out;
}

const SCALES: Record<string, number> = { k: 1e3, thousand: 1e3, million: 1e6, mn: 1e6, billion: 1e9, bn: 1e9 };
const SCALE_NAME: Record<number, string> = { 1e3: "thousand", 1e6: "million", 1e9: "billion" };
const CURRENCY: Record<string, string> = { $: "USD", usd: "USD", "€": "EUR", eur: "EUR", "£": "GBP", gbp: "GBP", "₹": "INR", inr: "INR" };
const PERIOD_WORDS: [Period, RegExp][] = [
  ["day", /\b(per day|a day|each day|daily|days?)\b/i],
  ["week", /\b(per week|a week|each week|weekly|weeks?)\b/i],
  ["month", /\b(per month|a month|each month|monthly|months?)\b/i],
  ["quarter", /\b(per quarter|each quarter|quarterly|quarters?)\b/i],
  ["year", /\b(per year|a year|each year|per annum|yearly|annual|annually|years?)\b/i],
];
// Period words in a draft that state a rate or a span ("monthly", "per year"), not just a date ("in 2012").
const DRAFT_PERIODS: [Period, RegExp][] = [
  ["day", /\b(per day|a day|each day|daily)\b/i],
  ["week", /\b(per week|a week|each week|weekly)\b/i],
  ["month", /\b(per month|a month|each month|monthly)\b/i],
  ["quarter", /\b(per quarter|each quarter|quarterly)\b/i],
  ["year", /\b(per year|a year|each year|per annum|yearly|annual|annually)\b/i],
];

export type DraftQuantity = { raw: string; value: number; percent: boolean; permille: boolean; scale?: number; currency?: string };

/** The numbers a draft states, with the percent sign, scale word and currency written around each. */
export function draftQuantities(draft: string): DraftQuantity[] {
  const out: DraftQuantity[] = [];
  const re = /(\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)?(-?\d[\d,]*(?:\.\d+)?)(?:\s?(%|‰|percent\b|per cent\b|per thousand\b|per mille\b|k\b|thousand\b|million\b|mn\b|billion\b|bn\b))?(?:\s?(USD|EUR|GBP|INR)\b)?/gi;
  for (const m of draft.matchAll(re)) {
    const [raw, pre, num, word, post] = m;
    if (num.includes(",") && !/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(num)) continue;
    const value = Number(num.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const w = word?.toLowerCase();
    const cur = (pre ?? post)?.trim().toLowerCase();
    out.push({
      raw: raw.trim(), value,
      percent: w === "%" || w === "percent" || w === "per cent",
      permille: w === "‰" || w === "per thousand" || w === "per mille",
      ...(w && SCALES[w] ? { scale: SCALES[w] } : {}),
      ...(cur && CURRENCY[cur] ? { currency: CURRENCY[cur] } : {}),
    });
  }
  return out;
}

const near = (a: number, b: number) => a === b || Math.abs(a - b) <= 0.005 * Math.max(Math.abs(a), Math.abs(b), 1e-12);
/** A drafted number written with fewer decimals than the result still names it (12.3 for 12.3456). */
const names = (drafted: number, ev: number) => near(drafted, ev) || (() => {
  const d = (String(drafted).split(".")[1] ?? "").length;
  return Math.round(ev * 10 ** d) / 10 ** d === drafted;
})();
const keyHas = (e: UnitEvidence, re: RegExp) => !!e.key && re.test(e.key.replace(/[_\-.]/g, " "));
const RATIO = /\b(ratio|fraction|proportion)\b/i;
const PERCENT = /\b(percent|percentage|pct)\b|%/i;
const isRatio = (e: UnitEvidence) => ["ratio", "fraction", "proportion"].includes(e.meta?.unit ?? "") || keyHas(e, RATIO);
const isPercent = (e: UnitEvidence) => e.meta?.unit === "percent" || keyHas(e, PERCENT);
const scaleOf = (e: UnitEvidence): number | undefined => {
  const s = e.meta?.scale;
  if (s && s !== "one") return { thousand: 1e3, million: 1e6, billion: 1e9 }[s];
  if (keyHas(e, /\b(thousands?|k)\b/i)) return 1e3;
  if (keyHas(e, /\bmillions?\b/i)) return 1e6;
  if (keyHas(e, /\bbillions?\b/i)) return 1e9;
  return undefined;
};

export type UnitCheckInput = { question: string; draft: string; attempts: ChamberAttempt[]; calls: RecordedCall[] };

/** The draft's unit, scale, currency and period claims that the code results contradict, as Inner Door mismatches. */
export function unitMismatches(input: UnitCheckInput): string[] {
  const ok = input.attempts.filter((a) => a.execution_status === "OK");
  const evidence = collectEvidence(ok.map((a) => a.stdout), input.calls);
  const out: string[] = [];

  for (const q of draftQuantities(input.draft)) {
    const same = evidence.filter((e) => names(q.value, e.value));
    if (q.scale) {
      const scaled = q.value * q.scale;
      const word = SCALE_NAME[q.scale];
      if (!evidence.some((e) => near(scaled, e.value) || names(q.value, e.value / q.scale!)) && same.length && !same.some((e) => scaleOf(e) === q.scale)) {
        out.push(`"${q.raw}" says ${q.value} ${word}, but the code result is ${same[0].value}, not in ${word}s`);
      }
    }
    if (q.percent && same.some(isRatio) && !same.some(isPercent) && !evidence.some((e) => names(q.value / 100, e.value))) {
      out.push(`"${q.raw}" writes the ratio ${same.find(isRatio)!.value} as a percent; as a percent it is ${+(same.find(isRatio)!.value * 100).toPrecision(6)}%`);
    }
    if (q.permille && same.some(isPercent) && !evidence.some((e) => names(q.value / 1000, e.value))) {
      out.push(`"${q.raw}" says per thousand, but the code result ${same.find(isPercent)!.value} is a percent`);
    }
    if (q.currency) {
      const other = same.find((e) => e.meta?.currency && e.meta.currency !== q.currency);
      if (other && !same.some((e) => e.meta?.currency === q.currency)) out.push(`"${q.raw}" is in ${q.currency}, but the code result is in ${other.meta!.currency}`);
    }
  }

  // A period the draft states must come from the question, the code, a result's key or a result's declared period.
  const context = [input.question, ...ok.map((a) => a.code), ...evidence.map((e) => (e.key ?? "").replace(/[_\-.]/g, " "))].join("\n");
  const periods = new Set(evidence.map((e) => e.meta?.period).filter(Boolean));
  for (const [period, re] of DRAFT_PERIODS) {
    const m = input.draft.match(re);
    if (!m) continue;
    const supported = periods.has(period) || PERIOD_WORDS.find(([p]) => p === period)![1].test(context);
    if (!supported) out.push(`"${m[0]}" states a ${period}ly figure, but nothing in the question or the code results is per ${period}`);
  }
  return out;
}
