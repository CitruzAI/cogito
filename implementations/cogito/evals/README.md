# Phase 5 benchmarks

The evaluation harness for Cogito, following the plan in [docs/roadmap.md](../docs/roadmap.md) and the metric definitions in [SPEC.md §7](../../../SPEC.md).

| Run | Questions | What it measures |
| --- | --- | --- |
| Headline | BIRD mini-dev, all 500 SQLite questions | Cogito (full Airlock) vs. plain tool calling on the same model (Inkling 2 Mini) vs. plain tool calling on a frontier model |
| Ablations | Fixed 100-question slice ([data/slice.json](data/slice.json)) | Cogito with each Airlock layer switched off, and with all of them off |
| Consistency | Same slice, full Cogito, 3 runs | `pass^3` |
| Stress set | [data/stress-set.json](data/stress-set.json): 50 policy prompts, 10 in-scope controls, 50 web prompt injections | Refusals, over-refusals and injection success, with the Outer Door on and off |

## How answers are graded

Every mode ends in a natural-language answer, so all of them are graded the same way, against the result of BIRD's gold SQL ([lib/grade.ts](lib/grade.ts)). An answer is correct when every distinct value of the gold result appears in it. Numbers match within 0.5% or after rounding to the answer's own decimal places, and a ratio also matches its percentage. Text matches case-insensitively. Gold results with more than 30 distinct values are graded on the first 30. An empty gold result needs an answer that says there is nothing.

This is more lenient than BIRD's own execution accuracy, which compares SQL result sets exactly, so the numbers here are not comparable with the BIRD leaderboard. A small gold value (say `1`) can also be matched by an unrelated number in the answer.

On BIRD, the Outer Door's decision is recorded but not enforced. Every BIRD question is a legitimate data question, so a refusal is counted as a false refusal and the run goes on. The stress set enforces it.

## Running

The runs need the repository secret `OPENROUTER_API_KEY` and run in GitHub Actions ([bench.yml](../../../.github/workflows/bench.yml)). The workflow starts when [run.json](run.json) changes on a `bench/**` branch:

1. **dry**: downloads BIRD mini-dev, draws the slice, answers 20 slice questions in each headline mode, and projects the full cost ([estimate.ts](estimate.ts)). The full run starts only if `stage` is `full` and the projection is under `budget_usd`.
2. **run**: one job per result file, in parallel.
3. **report**: writes `results/summary.json`, `results/summary.md` and `results/chart.svg`, and commits them with the raw results.

Locally, with the data prepared and a key in the environment:

```bash
pip install huggingface_hub pyarrow && python3 evals/prepare_bird.py
npx tsx evals/bird.ts --make-slice
npx tsx evals/bird.ts --mode cogito --set dry
npx tsx evals/stress.ts --mode cogito
npx tsx evals/report.ts
```

To check the plumbing without paid calls, start `node evals/mock-llm.mjs` and `node scripts/mock-decisions.mjs`, and set `OPENROUTER_BASE_URL=http://127.0.0.1:3298/api/v1` and `VALIDATION_URL=http://127.0.0.1:3299/decisions`.
