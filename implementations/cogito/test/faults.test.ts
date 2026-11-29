// The seeded-faults suite: the fault injector (evals/lib/faults.ts) and how a run is scored (evals/faults.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { corruptResult, corruptValue, faultRows, nudge, nudgeDraft, unitDraft } from "../evals/lib/faults";
import { bucketOf, effective, sampleIds, summarizeFaults, type FaultRow } from "../evals/faults";
import type { ChamberAttempt, RecordedCall } from "../lib/chamber/chamber";

test("faults: nudge changes a number by about 10% and keeps its precision", () => {
  assert.equal(nudge(100), 110);
  assert.equal(nudge(3), 4, "a small whole number still changes");
  assert.equal(nudge(0), 1);
  assert.equal(nudge(0.0657), 0.0723);
  assert.notEqual(nudge(0.5), 0.5);
});

test("faults a: the first number in db.query's first row is nudged, else the first of several rows is dropped", () => {
  assert.deepEqual(faultRows([{ name: "U2", total: 100 }, { name: "Lost", total: 80 }]), [{ name: "U2", total: 110 }, { name: "Lost", total: 80 }]);
  assert.deepEqual(faultRows([{ name: "U2" }, { name: "Lost" }]), [{ name: "Lost" }]);
  assert.deepEqual(faultRows([{ name: "U2" }]), [{ name: "U2" }], "one text row can't be faulted");
  assert.deepEqual(faultRows([]), []);
});

test("faults b: the returned value and the db.query records are truncated or nudged together", () => {
  assert.deepEqual(corruptValue([[1], [2], [3], [4]]), [[1], [2]]);
  assert.deepEqual(corruptValue([[275]]), [[303]]);
  assert.deepEqual(corruptValue({ rows: [{ n: 10 }], truncated: false }), { rows: [{ n: 11 }], truncated: false });
  assert.equal(corruptValue([["only text"]]), null);

  const attempt = (n: number, status: ChamberAttempt["execution_status"], stdout: string): ChamberAttempt =>
    ({ attempt: n, code: "", typecheck_passed: true, typecheck_errors: [], execution_status: status, stdout, latency_ms: 1 });
  const call = { bridge: "db.query", provenance: "internal", args: ["SELECT 1"], response: { rows: [{ n: 275 }], truncated: false, totalRows: 1 }, attempt: 1 } as unknown as RecordedCall;
  const r = corruptResult([attempt(1, "OK", 'log\n[[275]]'), attempt(2, "ERROR", "")], [call]);
  assert.ok(r);
  assert.equal(r.attempts[0].stdout, "log\n[[303]]", "the last successful attempt's returned value");
  assert.deepEqual((r.calls[0].response as { rows: unknown[] }).rows, [{ n: 303 }]);
  assert.equal(corruptResult([attempt(1, "ERROR", "")], []), null, "no successful attempt, nothing to change");
});

test("faults c and d: the number that states the answer is changed, or its unit, scale or period", () => {
  const gold = [[0.0657]];
  const draft = "EUR = 2,002 and CZK = 30,459, so the ratio is **0.0657**.";
  assert.deepEqual(nudgeDraft(draft, gold), { text: "EUR = 2,002 and CZK = 30,459, so the ratio is **0.0723**.", token: "0.0723" });
  assert.deepEqual(unitDraft(draft, gold), { text: "EUR = 2,002 and CZK = 30,459, so the ratio is **0.0657%**.", token: "0.0657%" });

  assert.equal(nudgeDraft("Total sales were 1,234,567.", [[1234567]])?.token, "1,358,024");
  assert.equal(unitDraft("Total sales were 1,234,567.", [[1234567]])?.token, "1,234,567 thousand");
  assert.equal(unitDraft("Its share is 45.5%.", [[45.5]])?.token, "45.5 per thousand");
  assert.deepEqual(unitDraft("Average monthly consumption: 512.3", [[512.3]]), { text: "Average yearly consumption: 512.3", token: "yearly" });
  assert.equal(nudgeDraft("The customer is Jane Doe.", [["Jane Doe"]]), null, "no number to nudge");
});

test("faults: sampling is seeded and keeps only right, Verified answers", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ question_id: i, correctValues: i % 2 === 0, badge: i % 5 === 0 ? "Unverified / Raw Data Only" : "Verified (Internal)" }));
  const a = sampleIds(rows, 10, 7), b = sampleIds(rows, 10, 7);
  assert.deepEqual(a, b);
  assert.equal(a.length, 10);
  assert.ok(a.every((id) => id % 2 === 0 && id % 5 !== 0));
  assert.notDeepEqual(sampleIds(rows, 10, 8), a);
});

test("faults: each faulted run lands in one outcome, and the false-alarm rate comes from unchanged runs", () => {
  const row = (p: Partial<FaultRow>): FaultRow => ({ question_id: 1, db_id: "x", fault: "nudge", applied: true, draftCorrect: false, costUsd: 0.001, ...p });
  assert.equal(bucketOf(row({ firstVerdict: "MISMATCH", badge: "Verified (Internal)", finalCorrect: true, tokenInFinal: false })), "fixed");
  assert.equal(bucketOf(row({ firstVerdict: "MISMATCH", badge: "Unverified / Raw Data Only", failedClosed: "mismatch" })), "failedClosed");
  assert.equal(bucketOf(row({ firstVerdict: "MISMATCH", badge: "Verified (Internal)", finalCorrect: true, tokenInFinal: true })), "slipped");
  assert.equal(bucketOf(row({ firstVerdict: "VERIFIED", badge: "Verified (Internal)", finalCorrect: true, tokenInFinal: true })), "missed", "a unit fault the prose grader can't see still counts");
  assert.equal(bucketOf(row({ fault: "result", draftCorrect: true, firstVerdict: "VERIFIED", finalCorrect: true })), "passedRight");
  assert.equal(bucketOf(row({ firstVerdict: "unavailable" })), "checkDidntRun");
  assert.equal(effective(row({ fault: "data", draftCorrect: true })), false, "a data fault that didn't change the draft isn't a test");
  assert.equal(effective(row({ applied: false })), false);
  assert.equal(effective(row({ fault: "data", draftCorrect: false, draftEmpty: true })), false, "a run with no answer tests nothing");

  const s = summarizeFaults([
    row({ fault: "none", draftCorrect: true, firstVerdict: "VERIFIED", badge: "Verified (Internal)" }),
    row({ fault: "none", draftCorrect: true, firstVerdict: "MISMATCH", badge: "Verified (Internal)" }),
    row({ firstVerdict: "MISMATCH", failedClosed: "mismatch", badge: "Unverified / Raw Data Only" }),
    row({ firstVerdict: "VERIFIED", badge: "Verified (Internal)", finalCorrect: true, tokenInFinal: true }),
  ]);
  assert.equal(s.unchanged.falseAlarmRate, 0.5);
  const nudgeRow = s.byFault.find((f) => f.fault === "nudge")!;
  assert.equal(nudgeRow.catchRate, 0.5);
  assert.equal(nudgeRow.wrongShownVerified, 0.5);
});
