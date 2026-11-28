# The Airlock Pattern

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24637080.svg)](https://doi.org/10.5281/zenodo.24637080)

> Fast by default. Slow on purpose. Verified before consequences.

The Airlock Pattern is a framework-agnostic architecture for running small, open-weight language models as reliable, auditable data agents. The model never answers from memory. It writes statically typed code that runs in a zero-I/O sandbox, between two calibrated decision gates, and every answer leaves a trace that can be replayed offline.

The specification is [SPEC.md](SPEC.md) (v0.1-draft). This repository also holds implementations of it under [`implementations/`](implementations), starting with the reference implementation, [Cogito](implementations/cogito/README.md). New implementations are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

**Benchmark results are coming.** The evaluation harness (BIRD mini-dev, an Airlock stress set, ablations and `pass^3` consistency) is the next phase. No accuracy or cost claims are made until those numbers are published here.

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
- **Small models on multi-step tasks.** One compiler-checked script may hold up better than a long JSON tool loop on 3B to 4B models. This is the hypothesis the benchmarks test, not yet a result.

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
implementations/
  cogito/                                      the reference implementation (TypeScript, Next.js, QuickJS-WASM)
```

## License

Apache License 2.0. See [LICENSE](LICENSE).
