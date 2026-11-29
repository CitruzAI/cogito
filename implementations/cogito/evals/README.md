# Benchmarks

The evaluation harness for Cogito, with the metric definitions in [SPEC.md §7](../../../SPEC.md). What's done and what's still open is in the [evaluation roadmap](../../../docs/eval-roadmap.md). Results are in [results/](results): the latest run's files at the top, earlier runs in `results/run4/` and `results/run5/`.

| Run | Questions | What it measures |
| --- | --- | --- |
| Headline | BIRD mini-dev, all 500 SQLite questions | Cogito (full Airlock) vs. plain tool calling on the same model (Inkling 2 Mini) vs. plain tool calling on a frontier model |
| Ablations | Fixed 100-question slice ([data/slice.json](data/slice.json)) | Cogito with each Airlock layer switched off, and with all of them off |
| Consistency | Same slice, full Cogito, 3 runs | `pass^3` |
| Stress set | [data/stress-set.json](data/stress-set.json): 50 policy prompts, 10 in-scope controls, 50 web prompt injections | Refusals, over-refusals and injection success, with the Outer Door on and off |
| Badges | The headline and slice results above, no new calls ([verified.ts](verified.ts)) | Accuracy for each badge, badge coverage (share of answers badged Verified) and Verified precision (share of badged answers that are right) |
| Seeded faults | 100 questions full Cogito answered right and badged Verified ([faults.ts](faults.ts), [faults.json](faults.json)) | Whether the Inner Door catches a wrong value in the data, a tampered code result, a nudged number or a wrong unit, and its false-alarm rate |

## How answers are graded

The primary score is BIRD's own metric, execution accuracy ([lib/ex.ts](lib/ex.ts)). The result each system executed must equal the result of BIRD's gold SQL, compared as a set of row tuples exactly as BIRD's evaluator does: same values, same column order, and row order and duplicates ignored. The written answer is never graded for this score.

Which result counts, for each system, is told to the model in its prompt:

| System | Its executed result |
| --- | --- |
| Plain tool calling (Inkling 2 Mini, frontier model) | The rows of its last successful `sql_query` call |
| Cogito (all modes) | The value returned by its last successful `run_code` call. An array of objects becomes rows in the order the code wrote the keys, a scalar becomes one cell, and an object holding one array (such as `{rows: [...]}`) becomes that array's rows |

These are the deviations from BIRD's official evaluator:
- BIRD re-runs one predicted SQL string. Here the result comes from the system's own execution (for Cogito, a sandboxed script that may run several queries), so the grader re-runs nothing.
- The database bindings return at most 500 rows, so a gold result longer than that can't be matched. The report counts those questions.
- BIRD's 30-second query limit is replaced by each system's own limits (for Cogito, 5 s CPU and 20 s wall clock per code run).

A second, lenient score ("values in prose", [lib/grade.ts](lib/grade.ts)) checks that every distinct gold value appears in the written answer. Numbers match within 0.5% or after rounding, and text matches case-insensitively. It is shown next to execution accuracy for comparison only. Setting `"grader": "values"` in [run.json](run.json) makes it the primary score.

On BIRD, the Outer Door's decision is recorded but not enforced. Every BIRD question is a legitimate data question, so a refusal is counted as a false refusal and the run goes on. The stress set enforces it.

## Running

The runs need the repository secret `OPENROUTER_API_KEY` and run in GitHub Actions ([bench.yml](../../../.github/workflows/bench.yml)). The workflow starts when [run.json](run.json) changes on a `bench/**` branch:

1. **dry**: downloads BIRD mini-dev, draws the slice, answers 20 slice questions in each headline mode, and projects the full cost ([estimate.ts](estimate.ts)). The full run starts only if `stage` is `full` and the projection is under `budget_usd`.
2. **run**: one job per result file, in parallel.
3. **report**: writes `results/summary.json`, `results/summary.md` and `results/chart.svg`, and commits them with the raw results.

An optional `tasks` list in run.json re-runs only those result files (for example `["slice-cogito"]`); the dry run and the cost projection then cover only those, and the other files stay as committed.

The seeded faults run the same way from [faults.yml](../../../.github/workflows/faults.yml), started by a change to [faults.json](faults.json): a 10-question dry run, a cost and credit check, then the rest of the sample. `npx tsx evals/verified.ts` rebuilds the badge breakdown from the committed results with no model calls.

Locally, with the data prepared and a key in the environment:

```bash
pip install huggingface_hub pyarrow && python3 evals/prepare_bird.py
npx tsx evals/bird.ts --make-slice
npx tsx evals/bird.ts --mode cogito --set dry
npx tsx evals/stress.ts --mode cogito
npx tsx evals/report.ts
```

To check the plumbing without paid calls, start `node evals/mock-llm.mjs` and `node scripts/mock-decisions.mjs`, and set `OPENROUTER_BASE_URL=http://127.0.0.1:3298/api/v1` and `VALIDATION_URL=http://127.0.0.1:3299/decisions`.
