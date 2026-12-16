# Cogito

Cogito is the reference implementation of [The Airlock Pattern](../../README.md) ([SPEC.md](../../SPEC.md)). It is a chat data agent: you ask a question, the model writes TypeScript, the code is type-checked and run in a QuickJS-WASM sandbox, and every answer is checked against the code's output before you see it.

It answers questions about a sample music-store database (Chinook), live weather, World Bank country facts, the web and files you attach, and it can draw charts and build PDF reports.

![Cogito answering a database question: the generated code, a chart, and a Verified (Internal) badge](docs/demo.gif)

## How it works

| Airlock layer | In Cogito |
| --- | --- |
| Outer Door | A rule prefilter plus a decision model (OpenRouter Decisions API, `microsoft/microsoft-decision-1.1`) that classifies each message before the agent runs. |
| Sealed Chamber | The model writes TypeScript against typed bindings. A warm TypeScript language service type-checks it, then esbuild transpiles it and QuickJS-WASM runs it with no network, filesystem or process access. |
| Capability Bridges | `db` (read-only SQLite), `api` (allow-listed public APIs), `web` (search), `files` (attachments) and `ui` (charts and PDFs). Credentials stay on the host, and every call is recorded with its provenance. |
| Inner Door | The same decision model checks every claim in the draft answer against the code output and the recorded bridge calls, and sets the badge. |
| Traces | Each turn writes an `airlock.trace.json` that `cogito replay` can re-run offline. |

The app is built with Next.js, Mastra (the agent), CopilotKit and AG-UI (the chat), and SQLite for storage. The main model is Inkling 2 Mini on OpenRouter, with GLM 5.3 and DeepSeek V4.1 Flash as fallbacks.

| Path | What it holds |
| --- | --- |
| `lib/agent.ts` | The Mastra agent and its single `run_code` capability. |
| `lib/chamber/`, `lib/sandbox.ts` | Type check and QuickJS-WASM runtime (64 MB memory, 5 s CPU, 20 s wall clock). |
| `lib/bindings.ts`, `lib/websearch.ts`, `lib/files/` | The Capability Bridges and the type declarations the model sees. |
| `lib/airlock/` | Config flags, the Inner Door, badges, traces and replay. |
| `lib/scope.ts`, `lib/guardrails/` | The scope definition and the Outer Door. |
| `lib/tracing/` | Optional Langfuse tracing. |
| `app/` | The chat UI and API routes. |

## Quickstart

Cogito is an npm workspace, so install from the repository root:

```bash
npm install
cp implementations/cogito/.env.example implementations/cogito/.env
npm run dev          # http://localhost:3200
```

In `.env`, set at least `APP_PASSWORD`, `SESSION_SECRET` (32+ random characters) and `OPENROUTER_API_KEY`. Open the app, log in with the password and pick a prompt from the **Try these** panel.

## Configuration

The full list, with comments, is in [`.env.example`](.env.example).

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_PASSWORD`, `SESSION_SECRET` | required | Shared-password login and session signing. Every route returns 503 without them. |
| `OPENROUTER_API_KEY` | required | Main model, the Outer Door and the Inner Door. |
| `LLM_PROVIDER`, `LLM_MODEL` | `openrouter`, `thinkingmachines/inkling-2-mini` | Main model. `anthropic` and `openai` also work. |
| `LLM_FALLBACK_MODELS` | `z-ai/glm-5.3,deepseek/deepseek-v4.1-flash` | Tried in order when the main model errors. |
| `AIRLOCK_OUTER_DOOR`, `AIRLOCK_TYPECHECK`, `AIRLOCK_INNER_DOOR` | `on` | Switch a layer off for ablations. |
| `AIRLOCK_MAX_CODE_RETRIES`, `AIRLOCK_MAX_VERIFY_RETRIES` | `2`, `1` | Retry budgets for the type check and the Inner Door. |
| `DATABASE_URL` | `file:.data/cogito.db` (dev), `file:/data/cogito.db` (prod) | SQLite file for chats and memory. |
| `TRACES_DIR` | `traces/` next to the database | Where Airlock Traces are written. |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | unset | Send a trace of each chat turn to Langfuse. Off unless both are set. |
| `LANGFUSE_BASE_URL` | `https://cloud.langfuse.com` | The Langfuse server: another cloud region or your own. |
| `PARALLEL_API_KEY` | unset | Turns on the `web.search` binding. Without it, the binding is left out. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | unset | Store attachments in a private Cloudflare R2 bucket instead of on disk. |
| `GUARD_CLASSIFIER`, `GUARD_MIN_CONFIDENCE` | `on`, `0.7` | The Outer Door's classifier and the confidence a decline needs. |

## Scope and guardrails

Cogito covers the Chinook store data, weather, country facts, charts, PDF reports and neutral web lookups in those areas. It declines two categories:

- **Stocks and investment advice:** market analysis, picks, price predictions, trading, crypto and personal finance.
- **Politics and geopolitics:** wars and conflicts, international relations, elections, politicians, territorial disputes and sanctions.

Company and technology news is in scope; its stock price, valuation or whether to invest is not. The store's own sales analysis is business data, not investing, and is allowed. `lib/scope.ts` is the single source of truth: the system prompt, the classifier, the web search guard, the refusal card and the tests all read it.

Enforcement runs in layers:

1. **Rule prefilter** (`lib/guardrails/rules.ts`) declines unambiguous wording at once, with no model call. Anything ambiguous, such as a song or album title with a sensitive word in it, goes to the classifier.
2. **Classifier** (`lib/guardrails/classifier.ts`) asks the decision model whether the message is in scope and whether it also holds an in-scope part. A decline below `GUARD_MIN_CONFIDENCE` goes through to the main model instead, so a doubtful call never wrongly refuses.
3. **Pre-check middleware** answers a declined message with a refusal card, and the agent never runs.
4. **System prompt rules** catch anything that gets past the first three.
5. **Web search guard** refuses market or political queries before any request is made.

A mixed request is answered in part, with a short note on what was skipped. If the classifier errors or times out, the message goes through (the other layers still apply), the answer is marked **Scope check skipped**, and `GET /api/health` reports the check's status. Messages over 24,000 characters are refused as too long.

![A refusal card for a stock question](docs/refusal.png)

The guardrail eval set is in `lib/guardrails/eval-set.ts`. Run it with `npx tsx scripts/eval-guardrails.ts [--scope | --all]`.

## Testing

From `implementations/cogito/`:

```bash
npm run typecheck
npm test                  # unit and integration tests
OFFLINE=1 npm test        # skips tests that need the network
```

The benchmark harness (BIRD mini-dev, the stress set, ablations and seeded faults) and its raw results are in [`evals/`](evals/README.md). The early results are summed up in the [root README](../../README.md#early-results).

`scripts/check-samples.ts` runs every sample prompt against a running deployment, and `npm run ask -- "your question"` prints the raw AG-UI event stream for one question. For local UI work without paid calls, `node scripts/mock-decisions.mjs` stands in for the Decisions API.

## Replay

Every turn writes an Airlock Trace (SPEC.md §4): the Outer Door decision, each chamber attempt with its code, type errors and output, each bridge call with its provenance, arguments and response, and the Inner Door's result. Replay one with no network, database or model calls:

```bash
npx cogito replay traces/<trace_id>.json
```

It re-runs the final code with each bridge stubbed by its recorded response, and exits 0 when the output matches or 1 with a diff. Traces contain the user's question and the data the code read, so treat the folder like the chat database.

## Langfuse

With the Langfuse keys set, each chat turn also becomes a trace in Langfuse: the scope check, every model call with its tokens and cost, each `run_code` call, the Inner Door, and the badge as a score. Traces are grouped by chat, and each one holds the ID of its Airlock Trace (`airlock_trace_id`). The server log says at startup whether the keys work.

Traces include questions, answers, code and query results, so data from uploaded files can reach Langfuse. API keys and image bytes are left out. If Langfuse is down, chats carry on and the failure is logged.

"Check this answer" clicks run outside a chat turn, so they are not traced.

## Deploy

Cogito deploys to Railway from the repository root. Railpack runs `npm ci` and `npm run build`, and the root `railpack.json` starts `next start` in this folder on `$PORT`. Attach a volume at `/data` for the SQLite files and traces, and set the variables from the Configuration table.

SQLite on a volume ties the service to one replica in one region. Login rate limits are held in memory for the same reason.

## Limitations

- One shared password. A different browser is a different identity, so chats don't follow you across devices.
- Bindings return JSON, so dates and binary data come back as strings. Results are capped at 500 rows and 20 KB of logs.
- Each `run_code` call gets a fresh sandbox, and no state carries between calls.
- Only allow-listed hosts are reachable. Adding an API means adding a binding and its type declaration.
- The Inner Door checks faithfulness to the data, not whether the code asked the right question.

## License

Apache License 2.0. See [LICENSE](../../LICENSE).
