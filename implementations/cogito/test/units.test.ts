// Units in the types (lib/units.ts) and the Inner Door's deterministic unit check (lib/airlock/unit-check.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { columnUnits, isMeasure, measure } from "../lib/units";
import { dbQuery, withDatabase } from "../lib/bindings";
import { collectEvidence, draftQuantities, unitMismatches } from "../lib/airlock/unit-check";
import { runInnerDoor, type VerifyInput } from "../lib/airlock/inner-door";
import { toRows } from "../evals/lib/ex";
import type { ChamberAttempt, RecordedCall } from "../lib/chamber/chamber";

const CHINOOK = path.join(process.cwd(), "data", "chinook.sqlite");
const attempt = (stdout: string, code = ""): ChamberAttempt =>
  ({ attempt: 1, code, typecheck_passed: true, typecheck_errors: [], execution_status: "OK", stdout, latency_ms: 1 });
const check = (draft: string, stdout: string, question = "", calls: RecordedCall[] = []) =>
  unitMismatches({ question, draft, attempts: [attempt(stdout)], calls });

test("units: db.query returns the ontology's unit for each column returned as is", () => {
  const r = withDatabase(CHINOOK, () => dbQuery("SELECT Total, Total * 2 AS doubled, BillingCity AS city FROM Invoice LIMIT 1")) as { units?: Record<string, unknown> };
  assert.deepEqual(r.units, { Total: { currency: "USD" } }, "an expression has no origin column, so no unit");
  assert.equal(columnUnits("/nowhere/other.sqlite", [{ name: "x", table: "T", column: "x" }]), undefined, "a database with no declarations");
});

test("units: measure() tags a value, and EX grading reads it as the plain value", () => {
  const m = measure(0.0657, { unit: "ratio" });
  assert.ok(isMeasure(m));
  assert.deepEqual(toRows([[m]]), [[0.0657]]);
  assert.deepEqual(toRows([m]), [[0.0657]]);
  assert.deepEqual(toRows(m), [[0.0657]]);
  assert.deepEqual(toRows([{ name: "U2", total: measure(105.93, { currency: "USD" }) }]), [["U2", 105.93]]);
});

test("unit check: reads the numbers, units and keys in the code results", () => {
  const ev = collectEvidence(['[{"ratio":0.0657,"n":{"value":12,"period":"month","$measure":true}}]'], [
    { bridge: "db.query", provenance: "trusted_internal", args: [], response: { rows: [{ Total: 3.96 }], truncated: false, totalRows: 1, units: { Total: { currency: "USD" } } }, attempt: 1 } as unknown as RecordedCall,
  ]);
  assert.deepEqual(ev, [{ value: 0.0657, key: "ratio" }, { value: 12, key: "n", meta: { period: "month" } }, { value: 3.96, key: "Total", meta: { currency: "USD" } }, { value: 1, key: "totalRows" }]);
  assert.deepEqual(draftQuantities("It was $1,234.5, or 45%, about 2k a month."), [
    { raw: "$1,234.5", value: 1234.5, percent: false, permille: false, currency: "USD" },
    { raw: "45%", value: 45, percent: true, permille: false },
    { raw: "2k", value: 2, percent: false, permille: false, scale: 1000 },
  ]);
});

test("unit check: catches a wrong scale, percent, currency or period, and passes the right ones", () => {
  // Scale words.
  assert.equal(check("Total sales were 275 thousand.", "[[275]]").length, 1);
  assert.deepEqual(check("Total sales were 275 thousand.", "[[275000]]"), []);
  assert.deepEqual(check("About 1.2 million tracks.", "[[1234567]]"), [], "a rounded scaled number names the result");
  assert.deepEqual(check("Revenue was 275 thousand.", '[{"revenue_thousands":275}]'), [], "the key says thousands");
  // Percent and per thousand.
  assert.equal(check("The ratio is 0.0657%.", '[{"ratio":0.0657}]').length, 1);
  assert.equal(check("The ratio is 0.0657%.", JSON.stringify([[measure(0.0657, { unit: "ratio" })]])).length, 1);
  assert.deepEqual(check("The ratio is 6.57%.", '[{"ratio":0.0657}]'), []);
  assert.deepEqual(check("The share is 45.5%.", '[{"percentage":45.5}]'), []);
  assert.equal(check("The share is 45.5 per thousand.", '[{"percentage":45.5}]').length, 1);
  assert.deepEqual(check("The ratio is 0.0657.", '[[0.0657]]'), [], "no unit written, nothing to check");
  // Currency.
  assert.equal(check("The invoice came to €3.96.", "[[1]]", "", [{ bridge: "db.query", provenance: "trusted_internal", args: [], response: { rows: [{ Total: 3.96 }], units: { Total: { currency: "USD" } } }, attempt: 1 } as unknown as RecordedCall]).length, 1);
  assert.deepEqual(check("The invoice came to $3.96.", JSON.stringify([[measure(3.96, { currency: "USD" })]])), []);
  // Periods.
  assert.equal(check("Average yearly consumption: 512.3", "[[512.3]]", "What is the average monthly consumption?").length, 1);
  assert.deepEqual(check("Average monthly consumption: 512.3", "[[512.3]]", "What is the average monthly consumption?"), []);
  assert.deepEqual(check("It averages 40 per month.", JSON.stringify([[measure(40, { period: "month" })]]), "How busy is it?"), [], "the result's period");
  assert.deepEqual(check("Total for 2012 is 512.3", "[[512.3]]", "Total in 2012?"), [], "a date is not a rate");
});

test("unit check: the Inner Door treats a unit mismatch as a failed check, with no model call for it", async () => {
  let modelCalls = 0;
  const verify = async (_: VerifyInput) => { modelCalls++; return { verdict: "VERIFIED" as const, confidence: 0.9, mismatches: [] }; };
  const out = await runInnerDoor(
    { question: "What is the EUR to CZK customer ratio?", draft: "The ratio is 0.0657%.", attempts: [attempt('[{"ratio":0.0657}]')], calls: [] },
    { verify, synthesize: async () => "The ratio is 0.0657.", maxVerifyRetries: 1 },
  );
  assert.equal(out.attempts[0].verdict, "MISMATCH");
  assert.match(out.attempts[0].mismatches[0], /as a percent/);
  assert.equal(out.badge, "Verified (Internal)", "the corrected draft passes");
  assert.equal(out.finalText, "The ratio is 0.0657.");
  assert.equal(modelCalls, 1, "only the corrected draft went to the model");

  const closed = await runInnerDoor(
    { question: "What is the ratio?", draft: "The ratio is 0.0657%.", attempts: [attempt('[{"ratio":0.0657}]')], calls: [] },
    { verify, synthesize: async () => "Still 0.0657%.", maxVerifyRetries: 1 },
  );
  assert.equal(closed.failedClosed, "mismatch", "still wrong after the one correction: fail closed");
});
