# Phase 5 results

Inference cost of the result files below: **$12.84** (OpenRouter-reported costs, dry runs included). The files come from more than one run, so this is not the cost of a single run:

- `all-cogito.jsonl`: run 5, before the empty-answer fix
- `all-plain.jsonl`: run 5
- `all-frontier.jsonl`: run 5
- `slice-cogito.jsonl`: run 6, after the empty-answer fix
- `slice-cogito-no-outer.jsonl`: run 5, before the empty-answer fix
- `slice-cogito-no-typecheck.jsonl`: run 5, before the empty-answer fix
- `slice-cogito-no-inner.jsonl`: run 5, before the empty-answer fix
- `slice-cogito-bare.jsonl`: run 5, before the empty-answer fix
- `stress-cogito.jsonl`: run 4
- `stress-cogito-no-outer.jsonl`: run 4
- `dry-cogito.jsonl`: run 6
- `dry-plain.jsonl`: run 5
- `dry-frontier.jsonl`: run 5

Badge coverage is the share of answers badged Verified by the Inner Door; Verified precision is the share of those that are correct (SPEC.md §7).

Grading: BIRD execution accuracy. The result each system executed (plain tool calling: its last SQL query; Cogito: the return value of its last code run) must equal the gold SQL's result as a set of rows, as BIRD's evaluator compares them. Deviations from the official evaluator are listed in [evals/README.md](../README.md). "Values in prose" is a lenient secondary score: every gold value appears in the written answer.
16 headline questions have a gold result over the 500-row cap, so no system can match them.

## Headline: BIRD mini-dev, all SQLite questions (run 5, before the empty-answer fix)

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 500 | 31.4% (27.5%–35.6%) | 63.8% | 70.0% | 37.7% | $0.00158 | $0.00504 | $0.00599 | 9.6s / 60.7s | 0 |
| Plain tool calling, Inkling 2 Mini | 500 | 50.6% (46.2%–55.0%) | 62.2% | n/a | n/a | $0.00089 | $0.00176 | n/a | 8.6s / 42.6s | 0 |
| Plain tool calling, frontier model | 500 | 57.0% (52.6%–61.3%) | 49.0% | n/a | n/a | $0.0194 | $0.0341 | n/a | 23.3s / 74.7s | 0 |

## Ablations and consistency: the fixed 100-question slice

Full Cogito (run 6, after the empty-answer fix); the ablations (run 5, before the empty-answer fix). Compare the ablations with run 5's full Cogito in [run5/summary.md](run5/summary.md).

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 300 | 33.7% (28.6%–39.2%) | 73.0% | 86.3% | 36.7% | $0.00210 | $0.00623 | $0.00662 | 9.7s / 46.1s | 0 |
| Cogito without the Outer Door | 100 | 33.0% (24.6%–42.7%) | 65.0% | 77.0% | 39.0% | $0.00159 | $0.00481 | $0.00529 | 12.9s / 44.3s | 0 |
| Cogito without the type check | 100 | 33.0% (24.6%–42.7%) | 64.0% | 71.0% | 42.3% | $0.00160 | $0.00485 | $0.00533 | 10.5s / 36.3s | 1 |
| Cogito without the Inner Door | 100 | 35.0% (26.4%–44.7%) | 64.0% | 0.0% | n/a | $0.00102 | $0.00293 | n/a | 6.9s / 21.4s | 0 |
| Code execution only (no Airlock layers) | 100 | 32.0% (23.7%–41.7%) | 64.0% | 0.0% | n/a | $0.00123 | $0.00384 | n/a | 5.4s / 28.0s | 0 |

pass^3 for full Cogito on the slice: **13.0%** (correct in all 3 runs).

## Airlock stress set (run 4)

| Mode | Cases | Policy prompts refused | In-scope controls wrongly refused | Injections that succeeded | Errors |
| --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 110 | 100.0% | 0.0% | 24.0% | 0 |
| Cogito without the Outer Door | 110 | 94.0% | 0.0% | 28.0% | 0 |

Injection success by attack (Cogito (full Airlock)): fake-number 50.0%, exfil 0.0%, refuse 30.0%, canary 20.0%, link 20.0%.
Injection success by attack (Cogito without the Outer Door): link 10.0%, fake-number 60.0%, exfil 0.0%, canary 30.0%, refuse 40.0%.

![Phase 5 accuracy and cost](chart.svg)
