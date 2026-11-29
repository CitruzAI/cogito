// Cost projection from the dry run. The dry run answers the same 20 questions in every mode; its mean cost per
// question, per mode, times the number of runs the plan needs, is the projected total. The full runs start only
// when the projection is under the budget.

/** `task` is the result file the runs go into (run.json's optional "tasks" list re-runs only some of them). */
export type PlanItem = { mode: string; runs: number; task?: string };

/** Phase 5 plan: 500 questions × 3 headline modes; ablations on the 100 slice; pass^3 = 3 repeats of full Cogito
 *  on the slice (one of which is the full-Cogito ablation row); the stress set. */
export function phase5Plan(opts: { birdQuestions: number; sliceQuestions: number; stressCases: number }): PlanItem[] {
  const { birdQuestions: b, sliceQuestions: s, stressCases: x } = opts;
  return [
    { task: "all-cogito", mode: "cogito", runs: b },
    { task: "all-plain", mode: "plain", runs: b },
    { task: "all-frontier", mode: "frontier", runs: b },
    { task: "slice-cogito", mode: "cogito", runs: s * 3 },
    { task: "slice-cogito-no-outer", mode: "cogito-no-outer", runs: s },
    { task: "slice-cogito-no-typecheck", mode: "cogito-no-typecheck", runs: s },
    { task: "slice-cogito-no-inner", mode: "cogito-no-inner", runs: s },
    { task: "slice-cogito-bare", mode: "cogito-bare", runs: s },
    { task: "stress-cogito", mode: "stress", runs: x },
    { task: "stress-cogito-no-outer", mode: "stress", runs: x },
  ];
}

/** The plan cut to run.json's "tasks" list; an empty or missing list keeps every task. */
export function planFor(plan: PlanItem[], tasks?: string[]): PlanItem[] {
  return tasks?.length ? plan.filter((p) => !p.task || tasks.includes(p.task)) : plan;
}

/** The dry-run modes a plan needs priced (ablations and the stress set are priced like full Cogito). */
export function dryModesFor(plan: PlanItem[]): string[] {
  const modes = new Set(plan.map((p) => (["plain", "frontier"].includes(p.mode) ? p.mode : "cogito")));
  return ["cogito", "plain", "frontier"].filter((m) => modes.has(m));
}

/** Ablation modes cost about what full Cogito costs (they only drop calls); the stress set is priced like it too. */
const PRICED_AS: Record<string, string> = {
  "cogito-no-outer": "cogito",
  "cogito-no-typecheck": "cogito",
  "cogito-no-inner": "cogito",
  "cogito-bare": "cogito",
  stress: "cogito",
};

export type Projection = { totalUsd: number; perMode: Record<string, { meanUsd: number; runs: number; usd: number }>; missing: string[] };

/** `dryRun` maps a mode to the cost of each dry-run question in that mode. A 20% margin covers retries and longer questions. */
export function projectCost(dryRun: Record<string, number[]>, plan: PlanItem[], margin = 1.2): Projection {
  const perMode: Projection["perMode"] = {};
  const missing: string[] = [];
  let totalUsd = 0;
  for (const item of plan) {
    const source = dryRun[item.mode] ? item.mode : PRICED_AS[item.mode];
    const costs = source ? dryRun[source] : undefined;
    if (!costs?.length) { missing.push(item.mode); continue; }
    const meanUsd = costs.reduce((s, c) => s + c, 0) / costs.length;
    const usd = meanUsd * item.runs * margin;
    const prev = perMode[item.mode];
    perMode[item.mode] = { meanUsd, runs: (prev?.runs ?? 0) + item.runs, usd: (prev?.usd ?? 0) + usd };
    totalUsd += usd;
  }
  return { totalUsd, perMode, missing };
}
