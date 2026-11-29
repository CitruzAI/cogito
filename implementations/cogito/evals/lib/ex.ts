// BIRD's own metric, execution accuracy (EX): the result a system executed must equal the gold SQL's result,
// compared as sets of row tuples exactly as BIRD's evaluation script does (set(predicted_res) == set(ground_truth_res)).
//
// What counts as a system's executed result (the prose answer is never graded):
//   plain tool calling, frontier   the rows of its last successful sql_query call, in the query's column order;
//   Cogito (every mode)            the value returned by its last successful run_code call, turned into rows by
//                                  toRows() below (object keys in the order the code wrote them).
// Deviations from BIRD's evaluator, stated in evals/README.md:
//   - BIRD runs one predicted SQL string; here the result comes from the system's own execution (a sandboxed
//     script for Cogito), so the grader re-runs nothing;
//   - bindings cap results at 500 rows, so a gold result longer than that can't be matched (counted in the report);
//   - BIRD's 30 s query limit is replaced by the systems' own limits (for Cogito, 5 s CPU and 20 s wall clock per run).
import type { Cell } from "./grade";
import type { ChamberAttempt } from "../../lib/chamber/chamber";
import { isMeasure } from "../../lib/units";

export type Scalar = string | number | null;
export type ExecutedResult = { source: string; rows: Scalar[][]; truncated: boolean };

// A measure (lib/units.ts) is graded as its plain value.
const scalar = (v: unknown): Scalar =>
  isMeasure(v) ? v.value : v == null ? null : typeof v === "number" || typeof v === "string" ? v : typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "bigint" ? Number(v) : JSON.stringify(v);

/**
 * A returned value as rows:
 *   [{a, b}, …] → [[a, b], …]      [[a, b], …] → as is      [x, y] → [[x], [y]]      x → [[x]]
 *   {rows: […]}, or an object holding exactly one array → that array's rows
 *   any other object → one row of its values
 */
export function toRows(value: unknown): Scalar[][] {
  if (value === undefined) return [];
  if (Array.isArray(value)) {
    return value.map((r) =>
      Array.isArray(r) ? r.map(scalar) : r && typeof r === "object" && !isMeasure(r) ? Object.values(r as Record<string, unknown>).map(scalar) : [scalar(r)]);
  }
  if (value && typeof value === "object" && !isMeasure(value)) {
    const o = value as Record<string, unknown>;
    if (Array.isArray(o.rows)) return toRows(o.rows);
    const arrays = Object.values(o).filter(Array.isArray);
    if (arrays.length === 1) return toRows(arrays[0]);
    return [Object.values(o).map(scalar)];
  }
  return [[scalar(value)]];
}

/** Cogito's executed result: the return value of its last successful chamber attempt (its stdout's last line is that JSON). */
export function cogitoResult(attempts: ChamberAttempt[]): ExecutedResult {
  const last = [...attempts].reverse().find((a) => a.execution_status === "OK");
  if (!last) return { source: "none", rows: [], truncated: false };
  const line = last.stdout.split("\n").at(-1) ?? "null";
  let value: unknown;
  try { value = JSON.parse(line); } catch { return { source: "unparsable run_code result", rows: [], truncated: false }; }
  const truncated = !!(value && typeof value === "object" && (value as { truncated?: unknown }).truncated === true);
  return { source: `run_code attempt ${last.attempt}`, rows: toRows(value), truncated };
}

/** BIRD compares rows as Python tuples: same values, same column order, as a set (order and duplicates ignored). */
export function rowSet(rows: (Cell | Scalar)[][]): Set<string> {
  return new Set(rows.map((r) => JSON.stringify(r.map((c) => (typeof c === "bigint" ? Number(c) : c instanceof Uint8Array ? Buffer.from(c).toString("base64") : c)))));
}

export function sameResult(pred: (Cell | Scalar)[][], gold: Cell[][]): boolean {
  const a = rowSet(pred), b = rowSet(gold);
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
}

export const RESULT_ROW_CAP = 500;
export type ExGrade = { correct: boolean; source: string; rows: number; goldRows: number; goldOverCap: boolean };

export function gradeEx(result: ExecutedResult | undefined, goldRows: Cell[][]): ExGrade {
  const r = result ?? { source: "none", rows: [], truncated: false };
  return {
    correct: r.source !== "none" && sameResult(r.rows, goldRows),
    source: r.source, rows: r.rows.length, goldRows: goldRows.length, goldOverCap: goldRows.length > RESULT_ROW_CAP,
  };
}
