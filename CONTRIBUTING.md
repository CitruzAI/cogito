# Contributing

The Airlock Pattern is specified in [SPEC.md](SPEC.md) and is not tied to one language or framework. This repository holds the specification and its implementations. Contributions to either are welcome.

## Changing the specification

Open a pull request against SPEC.md that explains the problem it solves. Normative changes (anything with MUST, SHOULD or MAY) need a reason and, where possible, a change to at least one implementation that shows it works. Informative sections, examples and the "Where the Airlock Leaks" list are easier to change.

## Adding an implementation

1. **Folder.** Put it in `implementations/<name>/`, using a short lowercase name (for example `implementations/airlock-py/`). Keep everything it needs inside that folder: code, tests, data, scripts and docs.
2. **README.** Its `README.md` says what it is (the language, the chamber, the decision models), how to run it, and which conformance level it claims.
3. **Its own toolchain.** A JavaScript or TypeScript implementation can join the npm workspace (the root `package.json` picks up `implementations/*`). Any other language keeps its own build files in its folder and adds a job for them to `.github/workflows/ci.yml` that runs only its own tests.
4. **Root scripts stay working.** `npm run typecheck`, `npm test` and `npm run build` at the root must still pass.

## Claiming conformance

SPEC.md §6 defines three levels. The specification has no shared conformance test suite yet; until it does, an implementation claims a level by showing in its README, for each MUST of that level, where it is met and which test covers it. At each level that means at least:

- **Level 1 (Core):** a test that an out-of-scope request is refused with no code generation and no bridge call; a test that the sandbox has no network, filesystem, environment or process access; the typed ontology the model writes against; a test of the Inner Door on a faithful and on an unfaithful answer.
- **Level 2 (Hardened):** Level 1, plus a test that code failing the static type check never reaches the sandbox; tests of the Inner Door's single retry and of the fail-closed fallback; credentials that never enter the sandbox or the prompt.
- **Level 3 (Auditable):** Level 2, plus traces in the `airlock.trace.json` format of SPEC.md §4 for every request, provenance tags on every bridge call, the badges of §3.4, and a replay command that re-runs a trace offline and exits non-zero on any stdout mismatch.

Cogito's tests (`implementations/cogito/test/`) show one way to cover each of these. Shared fixtures (sample traces that every implementation's replay must accept, and a common stress set) are planned and will live at the repository root once they exist.

## Benchmarks

What's measured so far and what's still open is in [docs/eval-roadmap.md](docs/eval-roadmap.md). If you want to take one of the open items, open an issue first saying which, so two people don't build the same thing. New measurements should publish their raw rows, prompts and seeds next to the summary, the way [`implementations/cogito/evals/results/`](implementations/cogito/evals/results) does.

## Pull requests

Keep each pull request to one change, describe what a reader would see before and after it, and make sure CI passes. By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE).
