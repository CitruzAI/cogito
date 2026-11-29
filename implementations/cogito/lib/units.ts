// Units in the types: what a number is measured in, so the Inner Door can check the units, scales and periods a
// draft answer writes against the data instead of asking a model (lib/airlock/unit-check.ts).
//   - The ontology declares units for database columns (ONTOLOGY_UNITS below, or a `<db file>.units.json` next to
//     any other database). db.query returns them for every result column that comes straight from a declared
//     column, as `units: { <result column>: UnitMeta }`.
//   - Sandboxed code can tag any value it computes with measure(value, meta), for ratios, totals per month and the
//     like. A measure is a plain JSON object, so it survives stdout, traces and replay.
import fs from "node:fs";
import path from "node:path";

export type Scale = "one" | "thousand" | "million" | "billion";
export type Period = "day" | "week" | "month" | "quarter" | "year";
/** `unit` is a free word such as "ratio", "percent", "ms" or "bytes"; money goes in `currency` (ISO code). */
export type UnitMeta = { unit?: string; currency?: string; scale?: Scale; period?: Period };
export type Measure = UnitMeta & { value: number; $measure: true };

export const isMeasure = (v: unknown): v is Measure =>
  !!v && typeof v === "object" && (v as { $measure?: unknown }).$measure === true && typeof (v as { value?: unknown }).value === "number";

/** Unit declarations per database file name, keyed by "Table.Column". */
export const ONTOLOGY_UNITS: Record<string, Record<string, UnitMeta>> = {
  "chinook.sqlite": {
    "Invoice.Total": { currency: "USD" },
    "InvoiceLine.UnitPrice": { currency: "USD" },
    "Track.UnitPrice": { currency: "USD" },
    "Track.Milliseconds": { unit: "ms" },
    "Track.Bytes": { unit: "bytes" },
  },
};

const fileUnits = new Map<string, Record<string, UnitMeta>>();

/** The declared units for one database file: ONTOLOGY_UNITS, or `<file>.units.json` beside it. */
export function declaredUnits(dbFile: string): Record<string, UnitMeta> {
  const cached = fileUnits.get(dbFile);
  if (cached) return cached;
  let units = ONTOLOGY_UNITS[path.basename(dbFile)] ?? {};
  const side = `${dbFile}.units.json`;
  if (!Object.keys(units).length && fs.existsSync(side)) {
    try { units = JSON.parse(fs.readFileSync(side, "utf8")) as Record<string, UnitMeta>; } catch { units = {}; }
  }
  fileUnits.set(dbFile, units);
  return units;
}

/** Units for the result columns that come straight from a declared column (expressions have no origin, so none). */
export function columnUnits(dbFile: string, columns: { name: string; table: string | null; column: string | null }[]): Record<string, UnitMeta> | undefined {
  const declared = declaredUnits(dbFile);
  if (!Object.keys(declared).length) return undefined;
  const out: Record<string, UnitMeta> = {};
  for (const c of columns) {
    const meta = c.table && c.column ? declared[`${c.table}.${c.column}`] : undefined;
    if (meta) out[c.name] = meta;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The sandbox's measure() (also defined in the guest prelude): a value with its unit, currency, scale or period. */
export function measure(value: number, meta: UnitMeta): Measure {
  return { value, ...meta, $measure: true };
}
