# Seeded faults

Does the Inner Door catch an error planted in a run that was otherwise right? 100 BIRD questions that full Cogito answered right and badged Verified, sampled with a fixed seed (evals/faults.json). Total inference spent: **$0.56**. Errors: 0.

A fault is caught when the Inner Door's first check finds a mismatch. After a catch, the corrected draft is either badged Verified and right (retry fixed it), or the answer fails closed to the raw code output (Unverified), or the corrected draft is badged Verified but still wrong (slipped through). "Missed" is a wrong answer the first check passed and badged Verified.

## False alarms (unchanged runs)

91 clean runs with a right draft where the check ran: the first check flagged **8** (8.8%, 95% CI 4.5%–16.4%); 4 ended Unverified.

## Catch rate by fault

| Fault | Runs where it took effect | Caught (95% CI) | Retry fixed it | Failed closed | Slipped through, badged Verified | Missed, badged Verified | Not caught, answer still right | Check didn't run | Wrong answer badged Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a. Wrong value in the database results | 67 of 100 | 65.2% (53.1%–75.5%) | 14 | 17 | 12 | 23 | 0 | 1 | 53.0% |
| b. Code result changed before the check | 75 of 100 | 81.3% (71.1%–88.5%) | 8 | 35 | 18 | 0 | 14 | 0 | 24.0% |
| c. Number nudged in the draft | 87 of 100 | 86.2% (77.4%–91.9%) | 60 | 7 | 8 | 12 | 0 | 0 | 23.0% |
| d. Unit or period mismatch in the draft | 88 of 100 | 87.5% (79.0%–92.9%) | 69 | 8 | 0 | 11 | 0 | 0 | 12.5% |

How each fault is planted (evals/lib/faults.ts):
- a. Every db.query result has its first number nudged by about 10% (or, with no number, its first row dropped) in a second live run. It only counts where the draft came out wrong. Read its catch rate with care: only the first number of each result is changed, so when the code reads the same data twice, or in a second column or row, the true value is in the results too and the check catches the contradiction. A database value that is wrong everywhere would not be caught, because the Inner Door compares the answer with what the code read, not with the truth.
- b. The clean run's returned value is truncated (several rows) or nudged (one value), and the db.query bridge records the same way, before the Inner Door reads them. The draft stays as written.
- c. The number in the clean draft that states the answer is changed by about 10%.
- d. A period word in the clean draft is swapped (monthly and yearly), or the answer's unit or scale is changed with the digits kept (a fraction written as a percent, a percent as per thousand, or "thousand" added).
