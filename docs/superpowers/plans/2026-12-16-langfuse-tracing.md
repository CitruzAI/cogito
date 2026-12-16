# Langfuse Tracing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send one Langfuse trace per chat turn, covering both doors, every model call and every code run.

**Architecture:** `lib/tracing/langfuse.ts` owns an isolated OpenTelemetry provider and an AsyncLocalStorage holding the current parent observation. Existing seams call its helpers, which do nothing outside a traced turn.

**Tech Stack:** `@langfuse/tracing`, `@langfuse/otel`, `@langfuse/client` 6.x, `node:test`.

**Spec:** [docs/superpowers/specs/2026-12-16-langfuse-tracing-design.md](../specs/2026-12-16-langfuse-tracing-design.md)

## Global Constraints

- Off unless both keys are set; no global tracer provider is registered.
- A tracing error never reaches the chat stream.
- Never send API keys or image bytes.

## Review Focus

- Langfuse unreachable: the turn finishes at its normal speed with the same answer.
- A cancelled or failed turn: the trace still closes, marked as such.
- Two turns at once: steps never land in the other turn's trace.
- A turn with an image: the trace has a placeholder, not bytes.
- A refused message: a trace with the refusal and a Rejected badge, and no model step.

### Task 1: Tracing module

**Files:** create `lib/tracing/langfuse.ts`, `test/langfuse.test.ts`; modify `package.json`.

**Produces:**
- `langfuseConfigFromEnv(env): LangfuseConfig | null`
- `step<T>(name, type, input, fn, output?): Promise<T>` runs `fn` as a nested observation
- `startGeneration(name, { model, input }): Generation | undefined` with `firstToken()`, `end({...})`, `fail(error)`
- `langfuseMiddleware(owner, deps?)`, `cleanForTrace(value)`, `probeLangfuse(cfg, fetch)`

- [ ] Tests for config, cleaning, and each Review Focus line, run against an in-memory exporter; see them fail
- [ ] Implement; see them pass; commit

### Task 2: Hook up the turn

**Files:** modify `app/api/copilotkit/[[...slug]]/route.ts` (middleware right after `airlockTraceMiddleware`), `lib/metrics/turn.ts` (`metered`), `lib/decisions.ts` (`postDecisions`), `lib/guardrails/middleware.ts`, `lib/airlock/middleware.ts`, `lib/airlock/inner-door.ts`, `lib/agent.ts`, `instrumentation.ts`.

- [ ] Tests: streamed and non-streamed generations carry output, tokens and cost; decisions calls nest under their door; see them fail
- [ ] Implement; full suite, typecheck and build pass; commit

### Task 3: Check end to end, then document

**Files:** modify `.env.example`, `implementations/cogito/README.md`, `docs/estimation-log.md`.

- [ ] Run the built app against the mock LLM, mock decisions server and a local stand-in for Langfuse; confirm the observation tree, then repeat with Langfuse down
- [ ] Update docs; commit; open the PR
