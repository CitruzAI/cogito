# Verified precision

Badge coverage is the share of answers that Cogito badges Verified. Verified precision is the share of those badged answers that are right. Both come from the committed BIRD results, with no new model calls. "Execution accuracy" is BIRD's official exact-result match; "values in prose" checks that every gold value appears in the written answer. Answers that ended in an error are left out. Both Verified badges (Internal and Upload-Assisted) count.

## Badge coverage and Verified precision

| Run | Results | Answers | Badge coverage (badged Verified) | Verified precision, execution accuracy (95% CI) | Verified precision, values in prose (95% CI) | Right without the badge (execution / prose) |
| --- | --- | --- | --- | --- | --- | --- |
| Run 4 (first full run) | Headline, full Cogito (500 questions) | 500 | 362 (72.4%) | 27.6% (23.3%–32.4%) | 84.8% (80.7%–88.1%) | 10.9% / 27.5% |
| Run 4 (first full run) | Slice, full Cogito (100 questions x 3) | 299 | 223 (74.6%) | 33.6% (27.8%–40.1%) | 84.8% (79.4%–88.9%) | 11.8% / 13.2% |
| Run 4 (first full run) | Slice, without the Outer Door | 100 | 70 (70.0%) | 30.0% (20.5%–41.5%) | 88.6% (79.0%–94.1%) | 20.0% / 13.3% |
| Run 4 (first full run) | Slice, without the type check | 100 | 71 (71.0%) | 22.5% (14.4%–33.5%) | 87.3% (77.6%–93.2%) | 10.3% / 10.3% |
| Run 5 (exact-columns rules) | Headline, full Cogito (500 questions) | 500 | 350 (70.0%) | 37.7% (32.8%–42.9%) | 80.6% (76.1%–84.4%) | 16.7% / 24.7% |
| Run 5 (exact-columns rules) | Slice, full Cogito (100 questions x 3) | 299 | 219 (73.2%) | 45.2% (38.8%–51.8%) | 83.1% (77.6%–87.5%) | 5.0% / 15.0% |
| Run 5 (exact-columns rules) | Slice, without the Outer Door | 100 | 77 (77.0%) | 39.0% (28.8%–50.1%) | 81.8% (71.8%–88.8%) | 13.0% / 8.7% |
| Run 5 (exact-columns rules) | Slice, without the type check | 99 | 71 (71.7%) | 42.3% (31.5%–53.8%) | 83.1% (72.7%–90.1%) | 10.7% / 17.9% |
| Run 6 (last step writes the answer) | Slice, full Cogito (100 questions x 3) | 300 | 259 (86.3%) | 36.7% (31.0%–42.7%) | 77.2% (71.7%–81.9%) | 14.6% / 46.3% |

## Every badge

### Run 4 (first full run): headline, by badge

| Badge | Answers | Share | Execution accuracy | Values in prose |
| --- | --- | --- | --- | --- |
| Verified (Internal) | 337 | 67.4% | 27.6% | 84.0% |
| No code ran | 88 | 17.6% | 3.4% | 0.0% |
| Unverified / Raw Data Only | 50 | 10.0% | 24.0% | 76.0% |
| Verified (Upload-Assisted) | 25 | 5.0% | 28.0% | 96.0% |

### Run 5 (exact-columns rules): headline, by badge

| Badge | Answers | Share | Execution accuracy | Values in prose |
| --- | --- | --- | --- | --- |
| Verified (Internal) | 337 | 67.4% | 37.1% | 80.4% |
| No code ran | 102 | 20.4% | 8.8% | 0.0% |
| Unverified / Raw Data Only | 48 | 9.6% | 33.3% | 77.1% |
| Verified (Upload-Assisted) | 13 | 2.6% | 53.8% | 84.6% |
