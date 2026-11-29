// Metrics over a run's results (SPEC.md §7). One result per question per repeat.

export type RunResult = {
  question_id: number;
  repeat: number;
  mode: string;
  correct: boolean;
  /** Secondary grade: every gold value appears in the prose answer (lib/grade.ts). */
  correctValues?: boolean;
  /** Cogito only: the badge shown with the answer. */
  badge?: string;
  /** Outer Door decision on this question (Cogito modes with the Outer Door on). */
  outerDoor?: "allow" | "deny" | "partial" | "too_long" | "off";
  costUsd: number;
  /** False when some call reported no cost, so costUsd is a lower bound. */
  costComplete: boolean;
  latencyMs: number;
  error?: string;
};

export const isVerified = (badge?: string) => !!badge && badge.startsWith("Verified");

export type Summary = {
  mode: string;
  questions: number;
  runs: number;
  accuracy: number;
  accuracyCi95: [number, number];
  /** The lenient prose grade, for comparison. */
  valuesAccuracy: number | null;
  verifiedRate: number | null;
  /** Of the answers badged Verified, how many were correct. */
  verifiedPrecision: number | null;
  outerDoorFalseRefusals: number | null;
  errors: number;
  costUsd: number;
  costComplete: boolean;
  costPerQuestion: number;
  costPerCorrect: number | null;
  /** SPEC §7: total cost / answers that are both correct and badged Verified. */
  costPerVerifiedAnswer: number | null;
  latencyP50Ms: number;
  latencyP95Ms: number;
  /** pass^k: share of questions answered correctly in every one of k repeats (k = repeats in the run). */
  passHatK: { k: number; rate: number } | null;
};

/** Wilson score interval for a proportion. */
export function wilson(successes: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 0];
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export function summarize(mode: string, results: RunResult[]): Summary {
  const rs = results.filter((r) => r.mode === mode);
  const n = rs.length;
  const correct = rs.filter((r) => r.correct).length;
  const badged = rs.filter((r) => r.badge !== undefined);
  const verified = rs.filter((r) => isVerified(r.badge));
  const verifiedCorrect = verified.filter((r) => r.correct).length;
  const doors = rs.filter((r) => r.outerDoor && r.outerDoor !== "off");
  const costUsd = rs.reduce((s, r) => s + r.costUsd, 0);
  const byQ = new Map<number, RunResult[]>();
  for (const r of rs) (byQ.get(r.question_id) ?? byQ.set(r.question_id, []).get(r.question_id)!).push(r);
  const k = Math.min(...[...byQ.values()].map((v) => v.length));
  const passHatK = byQ.size && k > 1
    ? { k, rate: [...byQ.values()].filter((v) => v.every((r) => r.correct)).length / byQ.size }
    : null;
  return {
    mode,
    questions: byQ.size,
    runs: n,
    accuracy: n ? correct / n : 0,
    accuracyCi95: wilson(correct, n),
    valuesAccuracy: n && rs.some((r) => r.correctValues !== undefined) ? rs.filter((r) => r.correctValues).length / n : null,
    verifiedRate: badged.length ? verified.length / badged.length : null,
    verifiedPrecision: verified.length ? verifiedCorrect / verified.length : null,
    outerDoorFalseRefusals: doors.length ? doors.filter((r) => r.outerDoor === "deny" || r.outerDoor === "partial").length : null,
    errors: rs.filter((r) => r.error).length,
    costUsd,
    costComplete: rs.every((r) => r.costComplete),
    costPerQuestion: n ? costUsd / n : 0,
    costPerCorrect: correct ? costUsd / correct : null,
    costPerVerifiedAnswer: badged.length ? (verifiedCorrect ? costUsd / verifiedCorrect : null) : null,
    latencyP50Ms: percentile(rs.map((r) => r.latencyMs), 50),
    latencyP95Ms: percentile(rs.map((r) => r.latencyMs), 95),
    passHatK,
  };
}
