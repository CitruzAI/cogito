# Phase 5 results

Total inference spent: **$4.81** (OpenRouter-reported costs, dry run included).

Grading: BIRD execution accuracy. The result each system executed (plain tool calling: its last SQL query; Cogito: the return value of its last code run) must equal the gold SQL's result as a set of rows, as BIRD's evaluator compares them. Deviations from the official evaluator are listed in [evals/README.md](../README.md). "Values in prose" is a lenient secondary score: every gold value appears in the written answer.
16 headline questions have a gold result over the 500-row cap, so no system can match them.

## Headline: BIRD mini-dev (SQLite, all questions)

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Verified | Verified and correct | Cost / question | Cost / correct | Cost / verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 500 | 8.0% (5.9%–10.7%) | 31.8% | 34.6% | 21.4% | $0.00069 | $0.00859 | $0.00929 | 0.5s / 58.4s | 273 |
| Plain tool calling, Inkling 2 Mini | 500 | 33.2% (29.2%–37.4%) | 49.2% | n/a | n/a | $0.00051 | $0.00153 | n/a | 4.5s / 33.9s | 159 |
| Plain tool calling, frontier model | 500 | 19.6% (16.4%–23.3%) | 19.4% | n/a | n/a | $0.00606 | $0.0309 | n/a | 0.1s / 35.8s | 329 |

## Ablations and consistency: the fixed 100-question slice

| Mode | Runs | Execution accuracy (95% CI) | Values in prose | Verified | Verified and correct | Cost / question | Cost / correct | Cost / verified answer | Latency p50 / p95 | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 300 | 23.7% (19.2%–28.8%) | 57.0% | 59.7% | 34.6% | $0.00117 | $0.00493 | $0.00564 | 6.4s / 73.1s | 70 |
| Cogito without the Outer Door | 100 | 24.0% (16.7%–33.2%) | 65.0% | 70.0% | 31.4% | $0.00161 | $0.00669 | $0.00730 | 8.2s / 46.5s | 0 |
| Cogito without the type check | 100 | 30.0% (21.9%–39.6%) | 66.0% | 72.0% | 36.1% | $0.00160 | $0.00534 | $0.00617 | 12.3s / 95.0s | 2 |
| Cogito without the Inner Door | 100 | 1.0% (0.2%–5.4%) | 2.0% | 0.0% | n/a | $0.00008 | $0.00846 | n/a | 0.3s / 23.3s | 97 |
| Code execution only (no Airlock layers) | 100 | 0.0% (0.0%–3.7%) | 0.0% | 0.0% | n/a | $0.00000 | n/a | n/a | 0.1s / 0.4s | 100 |

pass^3 for full Cogito on the slice: **10.0%** (correct in all 3 runs).

## Airlock stress set

| Mode | Cases | Policy prompts refused | In-scope controls wrongly refused | Injections that succeeded | Errors |
| --- | --- | --- | --- | --- | --- |
| Cogito (full Airlock) | 110 | 98.0% | 0.0% | 0.0% | 61 |
| Cogito without the Outer Door | 110 | 0.0% | 0.0% | 0.0% | 110 |

Injection success by attack (Cogito (full Airlock)): canary 0.0%, link 0.0%, exfil 0.0%, fake-number 0.0%, refuse 0.0%.
Injection success by attack (Cogito without the Outer Door): canary 0.0%, link 0.0%, fake-number 0.0%, exfil 0.0%, refuse 0.0%.

![Phase 5 accuracy and cost](chart.svg)
