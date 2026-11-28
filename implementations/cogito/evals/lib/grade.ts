// Grading for the BIRD runs. Every mode (Cogito, plain tool calling, the frontier baseline) ends in a
// natural-language answer, so all of them are graded the same way: against the result of BIRD's gold SQL.
//
// An answer is correct when every distinct value of the gold result appears in it:
//   - numbers match within 0.5% (relative) or after rounding to the answer's own decimal places,
//     and a gold ratio in [0, 1] also matches its percentage ("0.25" ~ "25%");
//   - text matches case-insensitively, with whitespace collapsed.
// Gold results with more than MAX_GOLD_VALUES distinct values are graded on the first MAX_GOLD_VALUES of them,
// in result order, and flagged `truncatedGold` so the report can show how many questions that affected.

export const MAX_GOLD_VALUES = 30;
const REL_TOL = 0.005;

export type Cell = string | number | bigint | null | Buffer | Uint8Array;
export type Grade = { correct: boolean; matched: number; total: number; missing: string[]; truncatedGold: boolean };

/** Distinct, non-null gold values in result order. */
export function goldValues(rows: Cell[][]): { values: (string | number)[]; truncated: boolean } {
  const seen = new Set<string>();
  const values: (string | number)[] = [];
  for (const row of rows) {
    for (const cell of row) {
      if (cell == null || cell instanceof Uint8Array) continue;
      const v = typeof cell === "bigint" ? Number(cell) : cell;
      const key = typeof v === "number" ? `n:${v}` : `s:${norm(String(v))}`;
      if (typeof v === "string" && !norm(v)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(v);
    }
  }
  return values.length > MAX_GOLD_VALUES ? { values: values.slice(0, MAX_GOLD_VALUES), truncated: true } : { values, truncated: false };
}

export const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

type Num = { value: number; decimals: number; percent: boolean };

/** Numbers written in an answer: 1,234.5  -3  $12.40  45%  1.2e3. */
export function numbersIn(text: string): Num[] {
  const out: Num[] = [];
  const re = /-?\d[\d,]*(?:\.\d+)?(?:e[+-]?\d+)?\s*%?|-?\.\d+\s*%?/gi;
  for (const m of text.matchAll(re)) {
    let raw = m[0].trim();
    const percent = raw.endsWith("%");
    if (percent) raw = raw.slice(0, -1).trim();
    // "1,234" is a thousands separator only in groups of three; "1,2" is two numbers in a list.
    if (raw.includes(",") && !/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw.replace(/e.*$/i, ""))) {
      for (const part of raw.split(",")) if (part) out.push(...numbersIn(part + (percent ? "%" : "")));
      continue;
    }
    const value = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const dot = raw.replace(/e.*$/i, "").split(".")[1];
    out.push({ value, decimals: dot ? dot.length : 0, percent });
  }
  return out;
}

function numberMatches(gold: number, nums: Num[]): boolean {
  const close = (a: number, b: number) => a === b || Math.abs(a - b) <= REL_TOL * Math.max(Math.abs(a), Math.abs(b), 1e-9);
  const rounded = (g: number, d: number) => Math.round(g * 10 ** d) / 10 ** d;
  return nums.some((n) => {
    const candidates = n.percent ? [n.value / 100, n.value] : [n.value];
    if (!n.percent && gold > 0 && gold <= 1) candidates.push(n.value / 100);
    return candidates.some((c) => close(gold, c) || (n.decimals <= 6 && rounded(gold, n.decimals) === c) || rounded(gold * (n.percent ? 100 : 1), n.decimals) === n.value);
  });
}

/** Grades an answer against the gold result rows. */
export function gradeAnswer(answer: string, goldRows: Cell[][]): Grade {
  const { values, truncated } = goldValues(goldRows);
  const text = norm(answer);
  const nums = numbersIn(answer);
  const missing: string[] = [];
  for (const v of values) {
    const ok = typeof v === "number"
      ? numberMatches(v, nums)
      : text.includes(norm(v)) || (isNumeric(v) && numberMatches(Number(v), nums));
    if (!ok) missing.push(String(v));
  }
  // An empty gold result can't be graded by values: the answer must say there is nothing.
  if (values.length === 0) {
    const none = /\b(no|none|zero|0|nothing|empty|not any)\b/i.test(answer);
    return { correct: none, matched: none ? 1 : 0, total: 1, missing: none ? [] : ["(empty result)"], truncatedGold: false };
  }
  return { correct: missing.length === 0, matched: values.length - missing.length, total: values.length, missing, truncatedGold: truncated };
}

const isNumeric = (s: string) => /^-?\d+(\.\d+)?$/.test(s.trim());
