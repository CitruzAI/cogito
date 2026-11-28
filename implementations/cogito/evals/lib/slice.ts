// The fixed 100-question slice for ablations and pass^3: stratified by database and difficulty, drawn with a
// seeded PRNG so anyone with the same BIRD file gets the same IDs. The chosen IDs are committed (evals/data/slice.json).

export type BirdQuestion = {
  question_id: number;
  db_id: string;
  question: string;
  evidence?: string;
  SQL: string;
  difficulty?: string;
};

/** mulberry32: small, deterministic, good enough for sampling. */
export function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Picks `n` question IDs, each (db_id, difficulty) stratum getting its share of n by largest remainder,
 * then sorts the IDs. Throws when n exceeds the number of questions.
 */
export function stratifiedSlice(questions: BirdQuestion[], n: number, seed = 20261128): number[] {
  if (n > questions.length) throw new Error(`slice of ${n} from only ${questions.length} questions`);
  const strata = new Map<string, BirdQuestion[]>();
  for (const q of [...questions].sort((a, b) => a.question_id - b.question_id)) {
    const k = `${q.db_id}|${q.difficulty ?? "unknown"}`;
    (strata.get(k) ?? strata.set(k, []).get(k)!).push(q);
  }
  const keys = [...strata.keys()].sort();
  const exact = keys.map((k) => (strata.get(k)!.length * n) / questions.length);
  const take = exact.map(Math.floor);
  let left = n - take.reduce((s, x) => s + x, 0);
  const order = keys.map((_, i) => i).sort((i, j) => exact[j] - take[j] - (exact[i] - take[i]) || i - j);
  for (const i of order) { if (left <= 0) break; take[i]++; left--; }
  const rand = prng(seed);
  const ids: number[] = [];
  keys.forEach((k, i) => {
    const pool = [...strata.get(k)!];
    for (let j = pool.length - 1; j > 0; j--) {
      const r = Math.floor(rand() * (j + 1));
      [pool[j], pool[r]] = [pool[r], pool[j]];
    }
    ids.push(...pool.slice(0, take[i]).map((q) => q.question_id));
  });
  return ids.sort((a, b) => a - b);
}
