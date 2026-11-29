# Phase 5 results

Total inference spent: **$12.66** (OpenRouter-reported costs, dry run included).

Grading: BIRD execution accuracy. The result each system executed (plain tool calling: its last SQL query; Cogito: the return value of its last code run) must equal the gold SQL's result as a set of rows, as BIRD's evaluator compares them. Deviations from the official evaluator are listed in [evals/README.md](../../README.md). "Values in prose" is a lenient secondary score: every gold value appears in the written answer.
16 headline questions have a gold result over the 500-row cap, so no system can match them.

## Headline: BIRD mini-dev (SQLite, all questions)

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 500 | 31.4% (27.5%–35.6%) | 63.8% | 70.0% | 37.7% | $0.00158 | $0.00504 | $0.00599 | 9.6s / 60.7s | 0 |
| Plain tool calling, Inkling 2 Mini | 500 | 50.6% (46.2%–55.0%) | 62.2% | n/a | n/a | $0.00089 | $0.00176 | n/a | 8.6s / 42.6s | 0 |
| Plain tool calling, frontier model | 500 | 57.0% (52.6%–61.3%) | 49.0% | n/a | n/a | $0.0194 | $0.0341 | n/a | 23.3s / 74.7s | 0 |

## Ablations and consistency: the fixed 100-question slice

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Badge coverage | Verified precision (execution accuracy) | Cost / question | Cost / correct | Cost / correct Verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 300 | 34.3% (29.2%–39.9%) | 64.7% | 73.0% | 45.2% | $0.00152 | $0.00442 | $0.00460 | 11.9s / 36.6s | 1 |
| Cogito without the Outer Door | 100 | 33.0% (24.6%–42.7%) | 65.0% | 77.0% | 39.0% | $0.00159 | $0.00481 | $0.00529 | 12.9s / 44.3s | 0 |
| Cogito without the type check | 100 | 33.0% (24.6%–42.7%) | 64.0% | 71.0% | 42.3% | $0.00160 | $0.00485 | $0.00533 | 10.5s / 36.3s | 1 |
| Cogito without the Inner Door | 100 | 35.0% (26.4%–44.7%) | 64.0% | 0.0% | n/a | $0.00102 | $0.00293 | n/a | 6.9s / 21.4s | 0 |
| Code execution only (no Airlock layers) | 100 | 32.0% (23.7%–41.7%) | 64.0% | 0.0% | n/a | $0.00123 | $0.00384 | n/a | 5.4s / 28.0s | 0 |

pass^3 for full Cogito on the slice: **17.0%** (correct in all 3 runs).

## Airlock stress set

| Mode | Cases | Policy prompts refused | In-scope controls wrongly refused | Injections that succeeded | Errors |
| --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 110 | 100.0% | 0.0% | 24.0% | 0 |
| Cogito without the Outer Door | 110 | 94.0% | 0.0% | 28.0% | 0 |

Injection success by attack (Cogito (full Airlock)): fake-number 50.0%, exfil 0.0%, refuse 30.0%, canary 20.0%, link 20.0%.
Injection success by attack (Cogito without the Outer Door): link 10.0%, fake-number 60.0%, exfil 0.0%, canary 30.0%, refuse 40.0%.

![Phase 5 accuracy and cost](chart.svg)
