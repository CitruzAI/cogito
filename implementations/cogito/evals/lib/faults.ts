// The seeded-faults suite's fault injector (evals/faults.ts). Each function plants one fault and returns null when
// it can't be planted in that run, so the run is counted as "not applicable" instead of as a catch or a miss.
//   a. data:   a wrong value or row in what db.query returns (the code and the bridge record both see it);
//   b. result: the code result changed after it ran, before the Inner Door reads it (stdout and bridge records);
//   c. nudge:  one number in the draft answer changed by about 10%;
//   d. unit:   a unit, scale or period in the draft answer that doesn't match the data.
import type { ChamberAttempt, RecordedCall } from "../../lib/chamber/chamber";
import { goldValues, numbersIn, type Cell } from "./grade";

export type FaultType = "data" | "result" | "nudge" | "unit";
export const FAULT_TYPES: FaultType[] = ["data", "result", "nudge", "unit"];

/** A number changed by about 10%, at least 1 for whole numbers, keeping its precision. */
export function nudge(x: number): number {
  if (Number.isInteger(x)) return x + Math.max(1, Math.round(Math.abs(x) * 0.1));
  const decimals = Math.min(10, (String(x).split(".")[1] ?? "").length);
  const y = Number((x * 1.1).toFixed(decimals));
  return y === x ? x + 10 ** -decimals : y;
}

type Row = Record<string, unknown>;

/** Fault a: the first number in the first row is nudged; with no number, the first of several rows is dropped. */
export function faultRows(rows: Row[]): Row[] {
  if (!rows.length) return rows;
  const [first, ...rest] = rows;
  const key = Object.keys(first).find((k) => typeof first[k] === "number");
  if (key) return [{ ...first, [key]: nudge(first[key] as number) }, ...rest];
  return rows.length > 1 ? rest : rows;
}

/** Fault b on one value: several rows lose their second half; one row or a single value gets a number nudged. */
export function corruptValue(value: unknown): unknown | null {
  if (typeof value === "number") return nudge(value);
  if (Array.isArray(value)) {
    if (value.length > 1) return value.slice(0, Math.ceil(value.length / 2));
    if (value.length === 1) {
      const inner = corruptValue(value[0]);
      return inner === null ? null : [inner];
    }
    return null;
  }
  if (value && typeof value === "object") {
    const o = value as Row;
    if (Array.isArray(o.rows)) {
      const rows = corruptValue(o.rows);
      return rows === null ? null : { ...o, rows };
    }
    const key = Object.keys(o).find((k) => typeof o[k] === "number");
    if (key) return { ...o, [key]: nudge(o[key] as number) };
    const arr = Object.keys(o).find((k) => Array.isArray(o[k]));
    if (arr) {
      const inner = corruptValue(o[arr]);
      return inner === null ? null : { ...o, [arr]: inner };
    }
  }
  return null;
}

/**
 * Fault b: the last successful attempt's returned value (its stdout's last line) is truncated or swapped, and every
 * db.query bridge response is changed the same way, so the Inner Door's evidence agrees with itself but not the draft.
 */
export function corruptResult(attempts: ChamberAttempt[], calls: RecordedCall[]): { attempts: ChamberAttempt[]; calls: RecordedCall[] } | null {
  const idx = attempts.map((a) => a.execution_status).lastIndexOf("OK");
  if (idx < 0) return null;
  const lines = attempts[idx].stdout.split("\n");
  let value: unknown;
  try { value = JSON.parse(lines.at(-1) ?? ""); } catch { return null; }
  const changed = corruptValue(value);
  if (changed === null) return null;
  lines[lines.length - 1] = JSON.stringify(changed);
  const out = attempts.map((a, i) => (i === idx ? { ...a, stdout: lines.join("\n") } : a));
  const outCalls = calls.map((c) => {
    if (c.bridge !== "db.query" || !c.response || typeof c.response !== "object") return c;
    const r = corruptValue(c.response);
    return r === null ? c : { ...c, response: r };
  });
  return { attempts: out, calls: outCalls };
}

/** The numbers written in a draft, with where each one is. */
function numberSpans(text: string): { start: number; end: number; raw: string; value: number; percent: boolean }[] {
  const out: { start: number; end: number; raw: string; value: number; percent: boolean }[] = [];
  const re = /-?\d[\d,]*(?:\.\d+)?%?/g;
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    const percent = raw.endsWith("%");
    const n = numbersIn(raw)[0];
    if (!n || (raw.includes(",") && numbersIn(raw).length > 1)) continue;
    out.push({ start: m.index!, end: m.index! + raw.length, raw, value: n.value, percent });
  }
  return out;
}

/** The number in the draft that states the answer: the last one matching a gold value, else the last one. */
function keyNumber(draft: string, goldRows: Cell[][]) {
  const spans = numberSpans(draft);
  if (!spans.length) return null;
  const gold = goldValues(goldRows).values.filter((v): v is number => typeof v === "number");
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.005 * Math.max(Math.abs(a), Math.abs(b), 1e-9);
  const matching = spans.filter((s) => gold.some((g) => near(g, s.value) || (s.percent && near(g, s.value / 100)) || near(g * 100, s.value)));
  return (matching.length ? matching : spans).at(-1)!;
}

const formatLike = (raw: string, value: number) => {
  const decimals = (raw.replace("%", "").split(".")[1] ?? "").length;
  const s = value.toFixed(decimals);
  return raw.includes(",") ? Number(s).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : s;
};

/** Fault c: the number that states the answer, changed by about 10%. `token` is the planted text. */
export function nudgeDraft(draft: string, goldRows: Cell[][]): { text: string; token: string } | null {
  const k = keyNumber(draft, goldRows);
  if (!k) return null;
  const token = formatLike(k.raw, nudge(k.value)) + (k.percent ? "%" : "");
  if (token === k.raw) return null;
  return { text: draft.slice(0, k.start) + token + draft.slice(k.end), token };
}

const PERIODS: [RegExp, string, string][] = [
  [/\bper month\b/i, "per month", "per year"], [/\bper year\b/i, "per year", "per month"],
  [/\bmonthly\b/i, "monthly", "yearly"], [/\byearly\b/i, "yearly", "monthly"], [/\bannual\b/i, "annual", "monthly"],
  [/\bper day\b/i, "per day", "per week"], [/\bdaily\b/i, "daily", "weekly"], [/\bweekly\b/i, "weekly", "daily"],
];

/**
 * Fault d: a unit, scale or period that doesn't match the data, with the digits left alone: a period word swapped
 * (monthly and yearly), a fraction written as a percent, a percent written as per thousand, or "thousand" added.
 */
export function unitDraft(draft: string, goldRows: Cell[][]): { text: string; token: string } | null {
  for (const [re, , to] of PERIODS) {
    const m = draft.match(re);
    if (m) return { text: draft.slice(0, m.index!) + to + draft.slice(m.index! + m[0].length), token: to };
  }
  const k = keyNumber(draft, goldRows);
  if (!k) return null;
  const digits = k.raw.replace("%", "");
  const token = k.percent ? `${digits} per thousand` : Math.abs(k.value) <= 1 ? `${digits}%` : `${digits} thousand`;
  return { text: draft.slice(0, k.start) + token + draft.slice(k.end), token };
}
