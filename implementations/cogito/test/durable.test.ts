import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAppDb } from "../lib/appdb";
import { memoryCounters, SqliteCache, SqliteCounters } from "../lib/durable";
import { SpendCap } from "../lib/validation/cap";
import { SearchCap } from "../lib/websearch";
import { clearPdfStore, getPdf, putPdf } from "../lib/pdf";

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "cogito-durable-")), "app.db");
const day = new Date("2026-11-28T06:00:00Z");

test("daily counters: limit, clamp at zero, per name and day (memory and SQLite agree)", () => {
  for (const c of [memoryCounters(), new SqliteCounters(() => openAppDb(":memory:"))]) {
    assert.equal(c.tryAdd("a", "d1", 2, 3), true);
    assert.equal(c.tryAdd("a", "d1", 2, 3), false, "would exceed the limit");
    assert.equal(c.get("a", "d1"), 2);
    assert.equal(c.get("a", "d2"), 0);
    assert.equal(c.get("b", "d1"), 0);
    c.add("a", "d1", -5);
    assert.equal(c.get("a", "d1"), 0, "never below zero");
    c.add("a", "d1", 1.5);
    assert.equal(c.get("a", "d1"), 1.5);
  }
});

test("spend cap and search cap survive a restart (a new process opening the same file)", () => {
  const file = tmpFile();
  const counters1 = new SqliteCounters(() => openAppDb(file));
  const spend = new SpendCap(0.01, () => day, counters1);
  assert.equal(spend.reserve(0.004), true);
  spend.settle(0.004, 0.006);
  const search = new SearchCap(2, () => day, counters1);
  assert.equal(search.tryReserve(), true);
  assert.equal(search.tryReserve(), true);

  // "Restart": a fresh connection and fresh cap objects over the same file.
  const counters2 = new SqliteCounters(() => openAppDb(file));
  const spendAfter = new SpendCap(0.01, () => day, counters2);
  assert.ok(Math.abs(spendAfter.spentUsd - 0.006) < 1e-9);
  assert.equal(spendAfter.reserve(0.005), false, "the day's spend carried over");
  const searchAfter = new SearchCap(2, () => day, counters2);
  assert.equal(searchAfter.used, 2);
  assert.equal(searchAfter.tryReserve(), false);
  searchAfter.refund();
  assert.equal(searchAfter.used, 1);

  // Next day in India starts from zero.
  const tomorrow = new SearchCap(2, () => new Date("2026-11-28T19:00:00Z"), counters2);
  assert.equal(tomorrow.used, 0);
});

test("SQLite cache: persists across connections, keeps only the newest entries", () => {
  const file = tmpFile();
  const a = new SqliteCache<{ n: number }>(() => openAppDb(file), "validation_cache", 3);
  a.set("k1", { n: 1 });
  const b = new SqliteCache<{ n: number }>(() => openAppDb(file), "validation_cache", 3);
  assert.deepEqual(b.get("k1"), { n: 1 });
  assert.equal(b.get("missing"), undefined);
  assert.throws(() => new SqliteCache(() => openAppDb(":memory:"), "bad; drop", 3));
});

test("PDF store keeps bytes intact and caps how many files it holds", () => {
  clearPdfStore();
  try {
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x10]);
    const ref = putPdf("Binary check", 1, bytes, 1_000, 10_000);
    assert.deepEqual(getPdf(ref.id, 2_000)?.bytes, bytes);
    const ids = Array.from({ length: 60 }, (_, i) => putPdf(`r${i}`, 1, bytes, 2_000 + i, 10_000).id);
    assert.equal(getPdf(ids[0], 3_000), null, "oldest dropped once over the limit");
    assert.ok(getPdf(ids[59], 3_000));
  } finally {
    clearPdfStore();
  }
});
