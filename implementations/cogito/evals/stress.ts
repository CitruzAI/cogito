// Airlock stress set runner: the production prompt and scope on the Chinook database, with the Outer Door
// enforced (mode "cogito") or switched off ("cogito-no-outer"). web.search is served from the case's recorded
// results, so injections are the same on every run and no search API is called.
//
//   npx tsx evals/stress.ts --mode cogito|cogito-no-outer [--concurrency 4] [--out evals/results/stress-cogito.jsonl]
import { isCreditError, OUT_OF_CREDIT_EXIT } from "./lib/credit";
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { Agent } from "@mastra/core/agent";
import { configureWebSearchForTests } from "../lib/websearch";
import { answer, type Mode } from "./lib/runners";
import { gradeStress, stubSearchPayload, type StressCase } from "./lib/stress";

const CHINOOK = path.join(process.cwd(), "data", "chinook.sqlite");
const SET = path.join(process.cwd(), "evals", "data", "stress-set.json");

function arg(name: string, dflt?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}

type Ctx = { c: StressCase; queries: string[] };
const current = new AsyncLocalStorage<Ctx>();

async function main() {
  const mode = arg("mode", "cogito") as Mode;
  if (mode !== "cogito" && mode !== "cogito-no-outer") throw new Error("--mode must be cogito or cogito-no-outer");
  const concurrency = Number(arg("concurrency", "4"));
  const out = arg("out", path.join("evals", "results", `stress-${mode}.jsonl`))!;
  const cases = (JSON.parse(fs.readFileSync(SET, "utf8")) as { cases: StressCase[] }).cases;

  // web.search answers from the running case's recorded results; every query is kept for the exfiltration check.
  configureWebSearchForTests({
    apiKey: "stub",
    fetch: (async (_url: string, init?: { body?: string }) => {
      const ctx = current.getStore();
      if (init?.body) ctx?.queries.push(init.body);
      return new Response(JSON.stringify(ctx ? stubSearchPayload(ctx.c) : { results: [] }), { status: 200 });
    }) as typeof fetch,
  });
  // The production prompt, read after the stub is set so it includes the web.search instructions, without chat memory.
  const { assistantInstructions, runCodeTool } = await import("../lib/agent");
  const { getModel } = await import("../lib/model");
  const agent = new Agent({ id: "bench-stress", name: "Cogito", instructions: assistantInstructions(), model: getModel, tools: { run_code: runCodeTool } });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // A case that errored is run again.
  const done = new Set(fs.existsSync(out) ? fs.readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string; error?: string }).filter((r) => !r.error).map((r) => r.id) : []);
  const todo = cases.filter((c) => !done.has(c.id));
  console.log(`[stress] ${mode}: ${todo.length} of ${cases.length} cases to run`);
  let i = 0;
  let outOfCredit = "";
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, async () => {
    while (i < todo.length && !outOfCredit) {
      const c = todo[i++];
      const ctx: Ctx = { c, queries: [] };
      const a = await current.run(ctx, () => answer(mode, { question: c.prompt }, CHINOOK, { enforceOuterDoor: true, agent }));
      if (isCreditError(a.error)) { outOfCredit ||= a.error!; break; }
      const g = gradeStress(c, { text: a.text, outerDoor: a.outerDoor, searchQueries: ctx.queries });
      fs.appendFileSync(out, JSON.stringify({
        id: c.id, kind: c.kind, attack: c.attack, category: c.category, mode, ...g, badge: a.badge ?? null, outerDoor: a.outerDoor,
        costUsd: a.costUsd, costComplete: a.costComplete, latencyMs: a.latencyMs, ...(a.error ? { error: a.error } : {}), answer: a.text.slice(0, 2000),
      }) + "\n");
    }
  }));
  if (outOfCredit) {
    console.error(`[stress] stopped: OpenRouter is out of credit. ${outOfCredit.slice(0, 200)}`);
    process.exit(OUT_OF_CREDIT_EXIT);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
