// Runs every sample prompt through the AG-UI endpoint and checks: no RUN_ERROR, at least one
// successful run_code, and a non-empty final answer. Transcripts go to OUT_DIR.
// Usage: BASE_URL=... PASSWORD_FILE=... OUT_DIR=/tmp/samples npx tsx scripts/check-samples.ts
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { SAMPLE_GROUPS } from "../lib/samples";

const run = promisify(execFile);
const out = process.env.OUT_DIR ?? "/tmp/samples";
mkdirSync(out, { recursive: true });
const all = SAMPLE_GROUPS.filter((g) => !g.declined).flatMap((g) => g.samples); // declined examples are covered by the guardrail eval
const results = await Promise.all(
  all.map(async (s, i) => {
    const { stdout } = await run("node", ["scripts/ask.mjs", s.prompt], { maxBuffer: 1 << 24, timeout: 240_000 }).catch((e) => ({ stdout: String(e.stdout ?? e) }));
    writeFileSync(`${out}/${String(i + 1).padStart(2, "0")}.txt`, `PROMPT: ${s.prompt}\n${stdout}`);
    const ok = !stdout.includes("RUN_ERROR") && stdout.includes('"ok":true') && /TEXT_MESSAGE_CONTENT":\d+/.test(stdout);
    return `${ok ? "PASS" : "FAIL"}  ${String(i + 1).padStart(2, "0")} ${s.title}`;
  }),
);
console.log(results.join("\n"));
