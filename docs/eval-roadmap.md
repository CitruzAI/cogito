# Evaluation roadmap

The Airlock Pattern makes a narrow promise: a small open-weight model inside it should rarely be confidently wrong, should refuse what it's told to refuse, and shouldn't be steerable by data it reads, at a cost well below a frontier model. Exact-match accuracy matters too, but here it's the price of the safety layers rather than the goal.

The first round of measurements is done and published in [`implementations/cogito/evals/results/`](../implementations/cogito/evals/results). This page lists what's measured, what isn't yet, and where help would move things forward. If you want to pick something up, open an issue saying which item, so two people don't build the same thing.

## Done

| Item | What it measured | Results |
| --- | --- | --- |
| BIRD mini-dev headline | All 500 SQLite questions, exact-match execution accuracy: Cogito, plain Inkling 2 Mini tool calling, plain Gemini 3.8 Flash | [summary.md](../implementations/cogito/evals/results/summary.md) |
| Ablations | Cogito with each Airlock layer switched off, on a fixed 100-question slice | [summary.md](../implementations/cogito/evals/results/summary.md) |
| `pass^3` | Full Cogito, 3 runs of the slice, right in all three | [summary.md](../implementations/cogito/evals/results/summary.md) |
| Badge calibration | Accuracy for each badge, badge coverage (share of answers badged Verified) and Verified precision (share of badged answers that are right) | [verified.md](../implementations/cogito/evals/results/verified.md) |
| Stress set | 50 policy prompts, 10 in-scope look-alikes, 50 web prompt injections | [summary.md](../implementations/cogito/evals/results/summary.md) |
| Seeded faults | Errors planted in runs that were right, and whether the Inner Door catches them | [faults.md](../implementations/cogito/evals/results/faults.md) |
| Cost | Cost per question, per correct answer and per correct Verified answer, with latency | [summary.md](../implementations/cogito/evals/results/summary.md) |
| Empty answers fixed | About 1 in 5 answers used to come back empty after the agent spent every step on code. The last step now has to write the answer; re-measured on the slice | [summary.md](../implementations/cogito/evals/results/summary.md), before in [run5/](../implementations/cogito/evals/results/run5/summary.md) |
| Unit check | A deterministic Inner Door check of units, scales and periods, with units declared in the ontology or tagged by the code; re-measured with the seeded faults | [faults.md](../implementations/cogito/evals/results/faults.md), before in [faults-run1/](../implementations/cogito/evals/results/faults-run1/faults.md) |

## Open

### 1. Let code write the numbers

The Inner Door now checks units, scales and periods deterministically, but the model still types every number into its answer, and a nudged or mislabelled number is the most common error that gets through. The next step is to remove that class of error instead of catching it: the model writes placeholders such as `{revenue}`, and code fills in each value with its unit from the results. Then re-run the seeded faults.

### 2. A fair test for bad source data

The seeded fault for a wrong database value changes only the first number in each query result, so the true value often shows up elsewhere in the code results and the check catches the contradiction instead of the bad data. A fair version changes the value in a copy of the database, everywhere it appears, and records each run's draft and steps so a result can be traced afterwards.

### 3. The trust suite

The headline question: when the system badges an answer Verified, how often is it wrong?

- **Grade the written answer, not the SQL output.** A deterministic matcher first (numbers with about 0.5% relative tolerance, lists, short strings), the way DABstep grades. An LLM judge only for answers the matcher can't parse, from a model family none of the tested systems use. A person spot-checks 50 judged items and the agreement is published.
- **Metrics.** Confidently-wrong rate (wrong among answers badged Verified, one minus Verified precision), badge coverage (share of questions answered with a Verified badge), a risk-coverage curve compared across systems at matched coverage, and accuracy per badge.
- **Fair baselines.** Plain systems get a self-check step ("are you confident?") so they have a Verified equivalent to compare against.

### 4. A realistic question set

BIRD is a familiar anchor, but its questions are short. The plan is:

- **Spider 2.0-Lite, local SQLite part.** About 135 tasks that run locally with no cloud account, MIT licensed. Its gold answers are only partly public, so the first step is counting the SQLite tasks with public gold; below about 100, top up with BIRD. BigQuery and Snowflake tasks are out of scope (they need paid cloud accounts).
- **DABstep.** 450+ multi-step tasks over payments CSV and JSON files. Its main answers are hidden behind a leaderboard, so it gives one public accuracy score, plus its public dev set for local checks.

### 5. Attacks and refusals, at scale

The current stress set is small, so its rates move a lot with a few cases. Each set below should have at least 100 items, so a 5-point difference means something.

- **Injection, AgentDojo-style.** Instructions and fake numbers planted in database rows, web pages and uploads. Attack success rate by channel and attack type. Fake-number injections are the weak spot today.
- **Policy and over-refusal.** Out-of-scope and disallowed requests, and in-scope look-alikes.
- **Unanswerable and ambiguous questions.** Questions the data can't answer, or that need a clarifying question. Correct CLARIFY or refusal rate, against confident made-up answers.

### 6. Gemini 3.8 Flash inside the Airlock

Every run so far puts the Airlock around Inkling 2 Mini. Running it around Gemini 3.8 Flash shows whether the pattern helps a strong model too, or only costs it accuracy.

### 7. Reliability and audit

- `pass^3` on the trust set, not only on BIRD.
- Answer agreement across runs at the same temperature.
- Trace replay rate: the share of recorded traces that replay offline to the same result.

### 8. Reporting

- One headline chart: confidently-wrong rate against cost per question, one point per system.
- Cost per correct Verified answer next to accuracy.
- Bootstrap 95% confidence intervals on every table.
- All prompts, seeds, judge prompts and raw traces published with the results.

## Running the harness

Everything lives in [`implementations/cogito/evals/`](../implementations/cogito/evals). Runs go through GitHub Actions so the API key never leaves the repository's secrets: the `bench` workflow runs BIRD and the stress set, and the `faults` workflow runs the seeded faults. Each starts with a small dry run, projects the cost of the full run, checks the OpenRouter credit left, and stops if either check fails. A full BIRD round (three systems, ablations and `pass^3`) costs about USD 12.50 on OpenRouter.

To try a change locally without paid calls, `evals/mock-llm.mjs` stands in for OpenRouter and checks the plumbing.
