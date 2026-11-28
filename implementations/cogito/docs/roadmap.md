# Possible upgrades and fixes

Status: **all four fixes done; image attachments and R2 uploads done; the other upgrades are ideas, not started.** Collected on 2026-11-28 from reading the code and from open items in chat. Effort is a rough guess: S is under a day, M is one to three days, L is more.

Items marked **(paper)** also matter for the benchmarks and write-up.

## Upgrades

| Item | Why | Effort | Status |
| --- | --- | --- | --- |
| **Answer-check feedback loop** (paper) | Today the answer check only shows a badge. A Partly verified or Unverified result could go back to the agent with the conflicting claims, so it fixes the answer and is checked again (one retry, then show the badge). This makes "verified before consequences" an actual loop and gives the paper a stronger self-correction story. Needs care: auto mode only, a retry cap, cost counted in the turn total, and the UI showing that a revision happened. | M | **Done** (#33): the Inner Door retries once with the mismatches, then fails closed to raw data. |
| **Ablation and baseline switches** (paper) | Env flags to turn off the scope check, the answer check and the sandbox retry, plus a plain-tool-calls mode. Needed for the paper's comparisons. | M | **Partly done** (#33): `AIRLOCK_OUTER_DOOR`, `AIRLOCK_TYPECHECK`, `AIRLOCK_INNER_DOOR` and retry counts; the plain-tool-calls baseline comes with the Phase 5 harness. |
| **Graded eval harness** (paper) | `scripts/check-samples.ts` is pass/fail on errors only. Planned (`evals/`): BIRD mini-dev (SQLite, graded by execution match), the full 500 questions only for the three-way headline (Cogito vs. plain Inkling 2 Mini vs. Gemini 3.8 Flash); every ablation and `pass^3` (3 runs) on one fixed, stratified 100-question slice with its IDs committed; an Airlock stress set as versioned JSON (about 50 out-of-scope or policy prompts, about 50 web prompt injections); a FaithBench or RAGTruth slice for Inner Door F1; `summary.json`/`summary.md` with the SPEC §7 metrics; under $50 of inference in total. BFCL and τ²-bench are out of scope for v0.1. | M | **In progress**: the harness, the stress set and the workflow are in `evals/`; results come from the Actions run (`evals/results/`). The FaithBench or RAGTruth slice is not built yet. |
| **Image attachments** | Images are refused because the GLM 5.3 fallback is text-only, though Inkling 2 Mini reads them. Options: a vision-capable fallback chain when a message carries an image, or describe the image with the primary model first and pass text on. | M | **Done** (#24): PNG, JPEG, WebP and GIF go to the main model as image input; a turn with images uses only the image-capable models of the chain. |
| **Cloudflare R2 for uploads** | The R2 code exists but production still writes uploads to the Railway volume. Needs a private bucket and the four R2 variables set. No code change. | S | **Done** (#22): live in production on the `cogito-uploads` bucket; files uploaded before stay on the volume and are still read from there. |
| **Scope check on attachments** | The scope check reads the user's message, not the text of attached files, so off-scope content in a file is only caught by the system prompt. Running the classifier over a short extract of each file would close that. | S | Not started |
| **Type check on @tsrs/wasm** (post-launch) | The type-check gate uses the TypeScript 5 compiler API (`typescript5`), because the repo's TypeScript 7 has no JS API. Once oxc-project's Rust port of TS 7, `@tsrs/wasm`, is stable (beta today), evaluate swapping it in, which would drop the extra TypeScript 5 dependency. No change before launch. | S | Not started |

## Fixes

| Item | Why | Effort | Status |
| --- | --- | --- | --- |
| **Stray "pie chart" label above chat charts** | Reported in testing: a type label shows above charts in the chat. Source not yet located in `app/components/`; find it and remove it. | S | **Done**: the chat chart caption printed the chart type ("Pie chart") before the title (`app/components/Chart.tsx`); it now shows the title only. |
| **Re-login hides older chats and files** | The chat identity is the session id (`lib/auth.ts`), a fresh UUID per login, and sessions expire after 7 days. Logging in again starts a new identity, so earlier chats and attachments disappear from view. A stable identity (a per-device id, or real user accounts) would fix it. | M | **Done**: a signed `cm_device` cookie (400 days, kept on logout) pins each browser to one identity, so logging in again shows the same chats and files. Existing sessions keep their id. Another browser or device is still another identity; sharing across devices needs real accounts. |
| **In-memory state lost on restart** | Generated PDFs (30-minute store), the answer-check spend cap, the web-search daily cap and the answer-check cache all live in process memory. A redeploy drops PDFs mid-download and resets the caps. Moving them to the SQLite app database would fix it and allow more than one replica. | M | **Done**: PDFs, both daily caps and the answer-check cache are in the SQLite app database on the volume (`lib/durable.ts`). Still one volume, so more than one replica would need shared storage. |
| **Fail-open scope check is silent** | When the classifier errors or times out, messages go through with only a log line. A counter or alert would show when the second layer is effectively off. | S | **Done**: counted per day in the app database, logged as `WARN` (and `ALERT` after three in a row), shown on the answer as "Scope check skipped", and reported by `GET /api/health`. |

## Done since

| Item | Status |
| --- | --- |
| **Chat history** | **Done**: runs are stored in `cogito-threads.db` (CopilotKit's SQLite runner), the Chats tab lists this browser's chats, New chat starts one, and the last chat reopens on load. Chats from before it aren't listed. |
| **Decision model** | **Done**: Microsoft-Decision-1.1 for both checks, Bison-1 retried once on 429/5xx (`DECISION_FALLBACK_MODEL`). |

## Not decided

- Whether the answer check should also run on answers with no code (it currently skips them; there is nothing to check against).
- Whether to keep one decision model for both checks (now Microsoft-Decision-1.1, Bison-1 as fallback) or let them use different ones (`GUARD_MODEL` already allows it).
