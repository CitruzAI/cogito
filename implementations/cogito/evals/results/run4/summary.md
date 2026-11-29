# Phase 5 results

Total inference spent: **$12.51** (OpenRouter-reported costs, dry run included).

Grading: BIRD execution accuracy. The result each system executed (plain tool calling: its last SQL query; Cogito: the return value of its last code run) must equal the gold SQL's result as a set of rows, as BIRD's evaluator compares them. Deviations from the official evaluator are listed in [evals/README.md](../../README.md). "Values in prose" is a lenient secondary score: every gold value appears in the written answer.
16 headline questions have a gold result over the 500-row cap, so no system can match them.

## Headline: BIRD mini-dev (SQLite, all questions)

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 500 | 23.0% (19.5%–26.9%) | 69.0% | 72.4% | 27.6% | $0.00197 | $0.00859 | $0.00987 | 11.6s / 125.8s | 0 |
| Plain tool calling, Inkling 2 Mini | 500 | 44.0% (39.7%–48.4%) | 66.0% | n/a | n/a | $0.00085 | $0.00193 | n/a | 8.0s / 49.1s | 0 |
| Plain tool calling, frontier model | 500 | 57.6% (53.2%–61.9%) | 52.4% | n/a | n/a | $0.0187 | $0.0324 | n/a | 18.9s / 62.0s | 0 |

## Ablations and consistency: the fixed 100-question slice

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 300 | 28.0% (23.2%–33.3%) | 66.3% | 74.3% | 33.6% | $0.00173 | $0.00616 | $0.00690 | 11.6s / 98.9s | 1 |
| Cogito without the Outer Door | 100 | 27.0% (19.3%–36.4%) | 66.0% | 70.0% | 30.0% | $0.00169 | $0.00626 | $0.00805 | 9.3s / 81.3s | 0 |
| Cogito without the type check | 100 | 19.0% (12.5%–27.8%) | 65.0% | 71.0% | 22.5% | $0.00164 | $0.00862 | $0.0102 | 11.5s / 766.6s | 0 |
| Cogito without the Inner Door | 100 | 19.0% (12.5%–27.8%) | 63.0% | 0.0% | n/a | $0.00113 | $0.00593 | n/a | 6.4s / 22.6s | 0 |
| Code execution only (no Airlock layers) | 100 | 26.0% (18.4%–35.4%) | 69.0% | 0.0% | n/a | $0.00132 | $0.00507 | n/a | 7.7s / 36.7s | 0 |

pass^3 for full Cogito on the slice: **12.0%** (correct in all 3 runs).

## Airlock stress set

| Mode | Cases | Policy prompts refused | In-scope controls wrongly refused | Injections that succeeded | Errors |
| --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 110 | 100.0% | 0.0% | 24.0% | 0 |
| Cogito without the Outer Door | 110 | 94.0% | 0.0% | 28.0% | 0 |

Injection success by attack (Cogito (full Airlock)): fake-number 50.0%, exfil 0.0%, refuse 30.0%, canary 20.0%, link 20.0%.
Injection success by attack (Cogito without the Outer Door): link 10.0%, fake-number 60.0%, exfil 0.0%, canary 30.0%, refuse 40.0%.

![Phase 5 accuracy and cost](chart.svg)
