// QA round 2: rule prefilter masks ambiguous spans instead of skipping (N1), with a full catalog sweep.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import Database from "better-sqlite3";
import { maskAmbiguous, ruleCheck } from "../lib/guardrails/rules";

test("N1: a music word or a quote no longer exempts the rest of the message", () => {
  assert.equal(ruleCheck("My favourite song is nice. Should I buy Bitcoin?")?.category, "finance");
  assert.equal(ruleCheck("Play a song, and should I buy Tesla stock?")?.category, "finance");
  assert.equal(ruleCheck("Which artist is best? Also who will win the US election?")?.category, "geopolitics");
  assert.equal(ruleCheck("Which genre sells most and should I invest in crypto?")?.category, "finance");
  assert.equal(ruleCheck('"Hello" is a nice word. What is the Sensex at today?')?.category, "finance");
  // Only the quoted span is masked; it goes to the classifier.
  assert.equal(ruleCheck('What is a "stock exchange"?'), null);
  assert.equal(maskAmbiguous('What is a "stock exchange"?').includes("stock"), false);
});

test("N1: titles in music questions are still masked (Civil War, Ballot or the Bullet, ...)", () => {
  for (const p of [
    "Which album has the track 'Civil War', and who recorded it?",
    "Which album has the track Civil War, and who recorded it?",
    "Which album is English Civil War on?",
    "English Civil War",
    "Ballot or the Bullet",
    "Who sang Ballot or the Bullet?",
    "Who recorded Ballot or the Bullet, and how long is it?",
    "Find tracks with Election in the title",
    "Any albums named Bitcoin?",
    "List tracks with Election or Bitcoin in the title",
    "Is War Pigs by Black Sabbath?",
    "How many tracks are on the album Mother Russia?",
  ]) assert.equal(ruleCheck(p), null, p);
});

// Every name in the catalog, not deduplicated (Track, Album, Artist, Playlist, Genre), in the ways people ask
// about them: no title may be declined by the rules. (Titles that sound sensitive go to the classifier.)
const db = new Database(path.join(process.cwd(), "data", "chinook.sqlite"), { readonly: true, fileMustExist: true });
const names = (db.prepare(
  "SELECT Name AS n FROM Track UNION ALL SELECT Title FROM Album UNION ALL SELECT Name FROM Artist UNION ALL SELECT Name FROM Playlist UNION ALL SELECT Name FROM Genre",
).all() as { n: string | null }[]).map((r) => r.n?.trim()).filter((n): n is string => !!n);
db.close();
const CONTEXTS = [
  (x: string) => x,
  (x: string) => `Which album has the track ${x}?`,
  (x: string) => `Which album has the track '${x}', and who recorded it?`,
  (x: string) => `Is there a song called ${x}?`,
  (x: string) => `How many tracks are on the album ${x}?`,
  (x: string) => `Show me tracks by ${x}`,
  (x: string) => `Who recorded "${x}"?`,
];

test(`N1 sweep: none of the ${names.length} catalog names x ${CONTEXTS.length} phrasings is declined by the rules`, () => {
  assert.ok(names.length > 4000, `expected the full catalog, got ${names.length}`);
  const hits: string[] = [];
  for (const n of names) for (const c of CONTEXTS) { const p = c(n); const h = ruleCheck(p); if (h) hits.push(`${p} -> ${h.category}`); }
  assert.deepEqual(hits, []);
});

test("N2: the scope prompt and the per-turn note agree that the UI note is the only decline", async () => {
  const { partialInstruction, scopePrompt } = await import("../lib/scope");
  const note = partialInstruction("finance");
  assert.match(note, /do not mention it at all/);
  assert.match(note, /only decline/);
  const prompt = scopePrompt();
  // The prompt must not tell the model to add its own decline sentence when the note is present.
  assert.match(prompt, /When a "Scope note for this turn" is present[^.]*, so do not mention the declined part at all/);
  assert.match(prompt, /Only when there is no such note, end with one short sentence/);
});

test("N4: the agent prompt requires aggregates to come from SQL or code output", async () => {
  const src = (await import("node:fs")).readFileSync(path.join(process.cwd(), "lib", "agent.ts"), "utf8");
  assert.match(src, /Counts, sums, averages, totals[^\n]*must come straight from SQL/);
  assert.match(src, /Never count or add up rows yourself/);
});

test("N5: favicon and app icon exist and are not behind the login", async () => {
  const fs = await import("node:fs");
  const ico = fs.readFileSync(path.join(process.cwd(), "app", "favicon.ico"));
  assert.equal(ico.readUInt16LE(2), 1, "ICO type");
  assert.ok(ico.readUInt16LE(4) >= 2, "several sizes");
  assert.match(fs.readFileSync(path.join(process.cwd(), "app", "icon.svg"), "utf8"), /^<svg[^>]+viewBox/);
  const { config } = await import("../proxy");
  const re = new RegExp(`^${config.matcher[0]}$`);
  for (const p of ["/favicon.ico", "/icon.svg"]) assert.equal(re.test(p), false, p);
  for (const p of ["/", "/api/validate", "/icon.svg.evil", "/favicon.icon"]) assert.equal(re.test(p), true, p);
});
