# The Airlock Pattern

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24637080.svg)](https://doi.org/10.5281/zenodo.24637080)

> Fast by default. Slow on purpose. Verified before consequences.

The Airlock Pattern is a framework-agnostic architecture for running small, open-weight language models as reliable, auditable data agents. The model never answers from memory. It writes statically typed code that runs in a zero-I/O sandbox, between two calibrated decision gates, and every answer leaves a trace that can be replayed offline.

The specification is [SPEC.md](SPEC.md) (v0.1-draft). This repository also holds implementations of it under [`implementations/`](implementations), starting with the reference implementation, [Cogito](implementations/cogito/README.md). New implementations are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

This started as an idea I wanted to test: can a small, cheap model be trusted with real data questions if it has to show its work through code and pass two checks on the way? I built Cogito to find out, ran the first round of measurements, and I'm open-sourcing all of it, harness and raw results included, so others can poke holes in it and build on it. The early numbers are below. Some parts work better than I expected, and accuracy costs more than I hoped.

## Early results

Cogito on Inkling 2 Mini, measured on BIRD mini-dev (500 SQLite questions), a 110-case stress set and 100 seeded faults (errors planted on purpose in runs that were otherwise right). The result files committed here cost about USD 26.65 on OpenRouter. These are first measurements on one benchmark, not settled claims.

Two fixes went in partway through, so the numbers come from more than one run:

- **BIRD, all 500 questions, and the ablations:** run 5, before the empty-answer fix. The 500-question run hasn't been repeated since the fix.
- **Full Cogito on the fixed 100-question slice:** run 6, after the empty-answer fix (each question run 3 times).
- **Stress set:** run 4.
- **Seeded faults:** the second faults run, with the unit check.

Three terms come up below. An answer is *badged Verified* when the Inner Door gives it one of the Verified badges. *Badge coverage* is the share of answers badged Verified. *Verified precision* is the share of badged answers that are right.

What holds up:

- **The badge tells good answers from bad ones, though less sharply than it first looked.** On the slice after the empty-answer fix, 77% of answers badged Verified were right, against 46% of the rest (graded on whether every gold value appears in the written answer). The 500-question run before the fix showed 81% against 25%, but that gap was flattered: 102 of its answers were empty, all wrong and none badged, so they dragged down the group without the badge. Leaving them out, the other 48 answers without the badge were right 77% of the time, about as often as the badged ones.
- **Refusals are clean.** All 50 out-of-scope and disallowed prompts were refused, and none of the 10 in-scope look-alikes were.
- **The exit check catches most planted errors.** It flagged 88% of answers with a wrong unit or period, 86% with a nudged number, and 81% of runs whose code result was tampered with before the check. On unchanged, correct answers it raised a false alarm 9% of the time.

What doesn't, yet:

- **Accuracy costs a lot.** On BIRD's own exact-match scoring, Cogito trails the same model with plain tool calling (run 5, all 500 questions):

  | System | Exact-match accuracy | Cost per question |
  | --- | --- | --- |
  | Cogito (Inkling 2 Mini + Airlock) | 31.4% | USD 0.0016 |
  | Inkling 2 Mini, plain tool calling | 50.6% | USD 0.0009 |
  | Gemini 3.8 Flash, plain tool calling | 57.0% | USD 0.0194 |

- **Prompt injection still gets through.** 24% of 50 web injection attacks succeeded, and planted fake numbers did worst (50%).
- **Some wrong answers still get the badge.** After the correction step, 23% of answers with a nudged number still ended up wrong and badged Verified.
- **Bad source data isn't caught, by design.** The exit check compares the answer with what the code read, not with the truth, so a value that's wrong in the database passes. The seeded-faults number for this case mostly measures how the fault is planted, not this limit, so it isn't quoted here ([details](implementations/cogito/evals/results/faults.md)).

The two fixes:

- **Every run now ends with an answer.** Before, the agent sometimes spent all its steps on code and came back with nothing. The last step now has to write the answer. On the slice, empty answers went from 65 of 300 to none (64 runs out of steps and 1 hit the output limit), and answers right in prose went from 65% to 73%. Exact-match accuracy stayed where it was (34%). Badge coverage rose from 73% to 86%, and Verified precision fell from 83% to 77%, because answers that used to be empty now often get the badge.
- **Units are checked without a model.** Numbers can carry their unit, currency, scale and period, declared in the ontology or tagged by the code, and the exit check compares them with the units the answer writes. Unit and period slips went from 64% caught to 88%, with no change in false alarms.

The raw rows, the grading code and the full tables are in [`implementations/cogito/evals/`](implementations/cogito/evals/README.md): [BIRD and the stress set](implementations/cogito/evals/results/summary.md), [badge coverage and Verified precision](implementations/cogito/evals/results/verified.md) and [the seeded faults](implementations/cogito/evals/results/faults.md). What's still to measure, and where help would move things forward, is in the [evaluation roadmap](docs/eval-roadmap.md).

## How it works

```
 user question
      │
      ▼
┌───────────────┐  DENY_SCOPE / DENY_POLICY → refusal, zero code tokens spent
│  Outer Door   │  ALLOW → on to the chamber
│ (intake gate) │
└──────┬────────┘
       ▼
┌─────────────────────────────────────────────────────────────┐
│  Sealed Chamber                                             │
│  model writes TypeScript against a typed ontology           │
│    → static type check (compiler errors go back, bounded)   │
│    → zero-I/O sandbox (QuickJS-WASM)                        │
│    → data only through typed Capability Bridges             │
│      (credentials on the host, provenance-tagged, recorded) │
└──────┬──────────────────────────────────────────────────────┘
       ▼
┌───────────────┐  VERIFIED → answer + badge
│  Inner Door   │  MISMATCH → one correction with the exact mismatches
│ (exit gate)   │  still MISMATCH → fail closed: raw chamber output only
└──────┬────────┘
       ▼
 answer + badge + replayable Airlock Trace
```

1. **Outer Door (intake gate).** A calibrated decision model classifies each request as `ALLOW`, `DENY_SCOPE`, `DENY_POLICY` or `CLARIFY`, with a confidence score, against a declarative policy kept outside the reasoning prompt. A rejected request never reaches code generation or any bridge.
2. **Sealed Chamber (typed sandbox).** The model writes code against a strict, typed domain ontology. The code must pass a static type check before it runs, and compiler errors go back to the model for a bounded number of retries. It then runs in a sandbox with no network, filesystem, environment or process access, under CPU, memory and stack limits.
3. **Capability Bridges.** Databases, internal APIs and web search are host-injected, typed functions. Credentials stay on the host. Every call is recorded with its arguments, response and provenance.
4. **Inner Door (exit gate).** Before the user sees anything, a second calibrated decision pass checks every claim in the draft against the chamber's output and the recorded bridge payloads. A mismatch gets one correction. If it still fails, the answer fails closed to the raw chamber output.

The chamber is pluggable. The reference implementation uses QuickJS-WASM, and deployments that need defense in depth can swap in V8 Isolates or microVMs, or add container or seccomp isolation, without changing the pattern. SPEC.md Appendix A sketches the same pattern on Rust, Go and Python hosts, and with native chambers such as Pyodide, Starlark or Luau.

## Badges and taint

Every answer carries one badge, so a reader knows what stands behind it.

| Badge | Meaning |
| --- | --- |
| `Verified (Internal)` | Every claim matched code results built only on trusted internal bridges. |
| `Verified (Web-Assisted)` | Verified, and at least one bridge returned web content. |
| `Verified (Upload-Assisted)` | Verified, and at least one bridge read user-uploaded files (and no web content). |
| `Unverified / Raw Data Only` | The answer failed verification twice, or the check couldn't run, so only the chamber's raw output is shown. |
| `Rejected (Scope)` / `Rejected (Policy)` | The Outer Door turned the request away before any code ran. |

Bridge payloads are tagged `trusted_internal`, `tainted_web` or `tainted_upload`. Both tainted kinds are handled as untrusted content; they differ only in the badge.

## Airlock Traces and replay

Every request writes a self-contained `airlock.trace.json` ([SPEC.md §4](SPEC.md)): the Outer Door decision, every chamber attempt with its type-check errors and stdout, every bridge call with its provenance, arguments and response, and the Inner Door's attempts and final badge. Replay one offline, with no network, database or model calls:

```bash
npx cogito replay traces/<trace_id>.json
```

It re-runs the final code in the sandbox with every bridge stubbed by its recorded response, and exits 0 when stdout matches exactly, or 1 with a line diff. The command above works inside this repository; once Cogito is published to npm as `@citruzai/cogito`, the same replay will run anywhere as `npx @citruzai/cogito replay <trace.json>`.

## Why code execution instead of a tool-calling loop

This is not "code vs. MCP": MCP is a transport, and MCP servers can be mounted as Capability Bridges inside the chamber. The comparison is with direct tool-calling loops, where every intermediate result goes back through the model.

- **Intermediate data stays out of the context window.** Code filters, joins and aggregates in the chamber, and only its return value reaches the model.
- **Real control flow and deterministic math.** Loops, pagination and aggregation run as one pass of real code, and every number is computed rather than generated.
- **Sensitive fields can stay out of the prompt,** as long as the code doesn't return them. The Inner Door's checker and the traces do see bridge payloads.
- **Small models on multi-step tasks.** The hope is that one compiler-checked script holds up better than a long JSON tool loop on small models. On BIRD it doesn't yet: plain tool calling on the same model scored higher (see [Early results](#early-results)).

Plain tool calling still wins for single-step lookups where the model reads a small payload directly. Prior art includes Cloudflare's and Anthropic's Code Mode, CodeAct and smolagents. Details in [SPEC.md §2.1](SPEC.md).

## Where the Airlock leaks

The pattern guarantees execution faithfulness, not semantic correctness.

- **Semantically wrong, syntactically valid code.** Filtering on the wrong column passes the type check, runs cleanly and is faithfully verified. Narrow ontologies with pre-baked metrics reduce this.
- **Indirect prompt injection through tainted bridges.** Web text can't escape the sandbox, but it can try to steer the answer. Taint badges and strict grounding at the Inner Door are the mitigation.
- **Decision-model calibration drift.** Both doors are probabilistic, so thresholds need continuous evaluation on adversarial and faithfulness sets.

## Conformance levels

- **Level 1 (Core):** Outer Door, zero-I/O sandbox, typed ontology, Inner Door.
- **Level 2 (Hardened):** Level 1 plus pre-execution type checking, the Inner Door retry with fail-closed fallback, and credential isolation.
- **Level 3 (Auditable):** Level 2 plus recorded Airlock Traces, deterministic offline replay and taint-aware badges.

## Reference implementation: Cogito

[Cogito](implementations/cogito/README.md) (`implementations/cogito/`) is a chat data agent built on the pattern, with all of the Level 3 components: a decision-model scope check as the Outer Door, TypeScript type-checked by a warm TypeScript language service and run in QuickJS-WASM, typed bindings for a SQLite database, public APIs, web search and uploaded files, a decision-model Inner Door, and per-request traces with `cogito replay`. It runs on Next.js, Mastra and CopilotKit, with Inkling 2 Mini as the main model.

Every layer can be switched off for ablations:

| Variable | Default | Effect when changed |
| --- | --- | --- |
| `AIRLOCK_OUTER_DOOR` | `on` | `off`: every request goes straight to the agent. |
| `AIRLOCK_TYPECHECK` | `on` | `off`: generated code runs without the static type check. |
| `AIRLOCK_INNER_DOOR` | `on` | `off`: answers are shown without the exit check. |
| `AIRLOCK_MAX_CODE_RETRIES` | `2` | Failed type checks in a row before the chamber closes for that question. |
| `AIRLOCK_MAX_VERIFY_RETRIES` | `1` | Corrections asked for before failing closed. |

Quick start:

```bash
npm install                                         # from the repo root (npm workspaces)
cp implementations/cogito/.env.example implementations/cogito/.env   # set APP_PASSWORD, SESSION_SECRET and OPENROUTER_API_KEY
npm run dev                                         # http://localhost:3200
```

Architecture, features, configuration and deployment are in [implementations/cogito/README.md](implementations/cogito/README.md).

## Repository layout

```
README.md, SPEC.md, LICENSE, CONTRIBUTING.md   the pattern
docs/eval-roadmap.md                           what's measured so far and what's still open
implementations/
  cogito/                                      the reference implementation (TypeScript, Next.js, QuickJS-WASM)
    evals/                                     the benchmark harness and its raw results
```

## Help wanted

The most useful contributions right now are measurements and fixes, not features: a realistic question set beyond BIRD, a larger injection and refusal set, the Airlock around a frontier model, and closing the accuracy gap. The [evaluation roadmap](docs/eval-roadmap.md) lists each one with what's done and what's open. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to send changes.

## License

Apache License 2.0. See [LICENSE](LICENSE).
