# The Airlock Pattern

**Specification, v0.1-draft**

> **Tagline:** "Fast by default. Slow on purpose. Verified before consequences."

| Field | Value |
| --- | --- |
| Title | The Airlock Pattern |
| Version | v0.1-draft |
| Status | Draft (v0.1) |
| Date | 2026-11-28 |
| Author | Kamalakannan J, Citruz AI |
| Contact | kamal@citruz.in |
| ORCID | [0009-0001-0136-8531](https://orcid.org/0009-0001-0136-8531) |
| DOI | [10.5281/zenodo.24637080](https://doi.org/10.5281/zenodo.24637080) (all versions) |
| License | Apache License 2.0 |
| Reference Implementation | Cogito (TypeScript / QuickJS-WASM) |
| Target Domain | Enterprise Data & Analytical Agents |

**How to cite:** Kamalakannan J. *The Airlock Pattern*, Specification v0.1-draft. Citruz AI, 2026. DOI: [10.5281/zenodo.24637080](https://doi.org/10.5281/zenodo.24637080). This DOI always resolves to the latest version; to cite v0.1.0 exactly, use [10.5281/zenodo.24637081](https://doi.org/10.5281/zenodo.24637081). (Machine-readable details are in [CITATION.cff](CITATION.cff).)

## 1. Abstract

The Airlock Pattern is a framework-agnostic architecture for running small, open-weight language models as reliable, auditable enterprise agents. Instead of relying on frontier models to reason over raw text and answer from memory, an Airlock isolates untrusted probabilistic generation inside a deterministic execution chamber bracketed by two calibrated decision gates:

1. **Outer Door (Intake Gate):** A fast, calibrated decision model enforces scope, policy, and authorization before any reasoning or code generation occurs.
2. **Sealed Chamber (Typed Sandbox + Capability Bridges):** A code-generating model writes statically typed code against a strict domain ontology and executes it inside a zero-I/O sandbox. External data is accessed exclusively through host-governed, typed Capability Bridges.
3. **Inner Door (Exit Gate):** A second calibrated decision pass verifies that every claim in the final response is faithful to the chamber's recorded execution outputs before the user sees it.

The key words **MUST**, **SHOULD**, and **MAY** in this document are to be interpreted as described in RFC 2119.

### 1.1 Components at a Glance (informative)

| Component | What it guarantees | How the reference implementation tests it |
| --- | --- | --- |
| Outer Door | A rejected request spends no code tokens and calls no bridge; every decision carries a confidence. | `implementations/cogito/test/guardrails.test.ts` (refusal without running the agent), `airlock-config.test.ts` (decision mapping, ablation switch) |
| Static type-check gate | Code that fails the type check never reaches the sandbox; retries are bounded. | `typecheck.test.ts` (wrong types, undeclared `fetch`, QuickJS-WASM never invoked, retry bound) |
| Sealed Chamber | No network, filesystem, environment or process access; CPU, memory and stack ceilings; a fresh runtime per run. | `sandbox.test.ts` (blocked `require`, `process`, `fetch`), `chamber-limits.test.ts` (loop, allocation bomb, recursion) |
| Capability Bridges | Every call is recorded with arguments, response and provenance; credentials stay on the host. | `inner-door.test.ts` (provenance recording), `validation.test.ts` (no key reaches the sandbox) |
| Inner Door | Unfaithful prose is corrected once, then fails closed to raw data; badges reflect taint. | `inner-door.test.ts` (clean pass, one-turn correction, fail closed, badge downgrade) |
| Airlock Trace and replay | Every request is recorded and its final code replays offline with an exact stdout match. | `trace-replay.test.ts` (trace shape, offline replay under 500 ms, tampered trace fails with a diff) |

## 2. Architectural Topology

| Stage | Component | Control Flow & Guarantee |
| --- | --- | --- |
| 1. Outer Door | Intake Gate (Calibrated Decision Model) | Classifies query as `ALLOW`, `DENY_SCOPE`, `DENY_POLICY`, or `CLARIFY`. Rejects out-of-scope or policy-violating queries with 0 code tokens spent. |
| 2. Sealed Chamber | Typed Sandbox (QuickJS-WASM / Pyodide / other Wasm runtimes) + Capability Bridges | Model generates typed code against the Domain Ontology → Static Type-Check Gate (retries on compiler error) → Zero-I/O execution. External DB, whitelisted APIs, and web search are exposed strictly as host-injected Typed Capability Bridges with VCR JSON recording. |
| 3. Inner Door | Exit Gate (Calibrated Decision Model) | Verifies prose claims against raw chamber outputs and recorded bridge payloads. Retries once on mismatch; fails closed (raw verified table or refusal) on second failure. Emits replayable Airlock Trace. |

**Figure 1. One request through the Airlock (informative).**

```mermaid
flowchart TD
    Q["User question"] --> OD{"Outer Door<br/>calibrated decision"}
    OD -- "DENY_SCOPE" --> RS["Refusal<br/>badge: Rejected (Scope)"]
    OD -- "DENY_POLICY" --> RP["Refusal<br/>badge: Rejected (Policy)"]
    OD -- "CLARIFY" --> CL["Clarifying question<br/>back to the user"]
    OD -- "ALLOW" --> GEN["Model writes typed code<br/>against the ontology"]
    GEN --> TC{"Static type check"}
    TC -- "errors, retries left" --> GEN
    TC -- "errors, retries spent" --> STOP["Chamber closes<br/>for this request"]
    TC -- "passes" --> SB["Zero-I/O sandbox run"]
    SB <--> BR[("Capability Bridges<br/>recorded with provenance")]
    SB --> DRAFT["Model drafts the answer<br/>from the chamber output"]
    DRAFT --> ID{"Inner Door<br/>faithfulness check"}
    ID -- "VERIFIED" --> OK["Answer<br/>badge: Verified (...)"]
    ID -- "MISMATCH, first time" --> FIX["Synthesizer gets the<br/>exact mismatches"]
    FIX --> ID
    ID -- "MISMATCH again,<br/>or check unavailable" --> RAW["Raw chamber output<br/>badge: Unverified / Raw Data Only"]
    RS & RP & OK & RAW --> TR[["Airlock Trace written"]]
```

**Figure 2. The same request as a sequence (informative).**

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant OD as Outer Door
    participant M as Code model
    participant TC as Type checker
    participant SB as Sandbox
    participant BR as Capability Bridges
    participant ID as Inner Door
    U->>OD: question
    OD-->>OD: classify (decision, confidence)
    alt DENY_SCOPE or DENY_POLICY
        OD-->>U: refusal, no code tokens spent
    else ALLOW
        OD->>M: question
        loop until the check passes (bounded)
            M->>TC: typed code
            TC-->>M: compiler errors
        end
        TC->>SB: code that passed
        SB->>BR: typed call (db.query, web.search, ...)
        BR-->>SB: JSON, recorded with provenance
        SB-->>M: return value and logs only
        M->>ID: draft answer
        ID-->>ID: check every claim against stdout and bridge payloads
        opt first MISMATCH
            ID->>M: exact mismatches
            M->>ID: corrected draft
        end
        ID-->>U: answer with its badge, or raw data (fail closed)
    end
```

### 2.1 Airlock Code Execution vs. Direct Tool-Calling Loops

This section is informative, not normative. The Airlock is compared here with direct tool-calling loops, where the model calls one tool per turn and reads every result back. It is not "code vs. MCP": MCP is a transport and discovery protocol, and MCP servers can be mounted as Typed Capability Bridges inside the Sealed Chamber. The approach builds on prior work on code execution for agents, including Cloudflare's and Anthropic's "Code Mode", CodeAct and smolagents.

1. **Intermediate data stays out of the context window.** In a direct tool-calling loop, every intermediate payload (500 database rows, a 20-page API response) goes back into the model's context. That costs tokens and latency and invites copy errors. Inside the Sealed Chamber, code filters, joins and aggregates in QuickJS-WASM, and only the value the code returns reaches the model.
2. **Real control flow and deterministic math.** Loops, conditionals, pagination and aggregation run as one pass of real code instead of many model round-trips. Sums, averages and percentages are computed by code, not generated token by token.
3. **Sensitive fields can be kept out of the prompt.** Raw rows are processed inside the chamber, so PII or raw ledger fields can be aggregated without entering the generating model's context. This holds only if the code's return value and logs exclude those fields, and if every other consumer of bridge payloads is accounted for. In the reference implementation, the generating model sees only the code's return value and logs (and, on an Inner Door retry, the chamber stdout), but the Inner Door's decision model also receives the recorded bridge payloads, and Airlock Traces store them on disk. A deployment handling PII **SHOULD** restrict Inner Door evidence to chamber stdout and protect trace storage.
4. **Small models on multi-step tasks: measured, and not supported so far.** Multi-turn JSON tool-calling loops tend to degrade on 3B to 4B models, which lose track of state and invent schema keys. The Airlock bets that one compiler-checked script against a typed ontology holds up better than a long tool loop. The first measurement does not bear this out. On BIRD mini-dev (500 SQLite questions, exact-match execution accuracy), the reference implementation on Inkling 2 Mini scored 31.4%, against 50.6% for the same model with plain tool calling and 57.0% for Gemini 3.8 Flash with plain tool calling. On a fixed 100-question slice, in the latest ablation run, switching off any one Airlock layer changed exact-match accuracy by no more than run-to-run noise. These are first results on one benchmark, from a run made before a fix that makes every agent run end with a written answer; the raw results are in the reference implementation's `evals/results/`.

**Where plain tool calling still wins:** single-step lookups where the model needs to read a small text payload directly (for example, "fetch this one support ticket and summarize it"). The Airlock is built for multi-step, data-heavy or high-consequence queries, not every trivial lookup.

## 3. Normative Component Requirements

### 3.1 Outer Door (Intake Gate)

- **Calibrated Decision Output:** The Outer Door **MUST** emit a structured classification (`ALLOW`, `DENY_SCOPE`, `DENY_POLICY`, `CLARIFY`) with a confidence score, rather than open-ended prose.
- **Zero-Work Rejection:** Queries classified as `DENY_SCOPE` or `DENY_POLICY` **MUST** terminate immediately without invoking the code-generation model or any Capability Bridge.
- **Policy Locality:** Domain boundaries and access policies **MUST** be declarative and inspectable outside the reasoning prompt.

### 3.2 Sealed Chamber (Typed Sandbox)

- **No Raw I/O:** The sandbox runtime **MUST NOT** expose raw network primitives (`fetch`, sockets), filesystem access, environment variables, or arbitrary host process execution.
- **Typed Ontology:** The code-generating model **MUST** be constrained to a statically typed interface representing the permitted schemas, entities, and operations.
- **Pre-Execution Static Verification:** Generated code **MUST** pass a static type-check (e.g., `tsc` / compiler API) before entering the sandbox. Compiler diagnostics **SHOULD** be fed back to the generator for bounded self-correction (recommended max: 2 retries).
- **Warm, Minimal Type-Checker:** Implementations **SHOULD** keep the static type-checker warm in memory (e.g., a persistent language service or compiler daemon, never a compiler process per request) and load only the minimal standard library matching the sandbox's zero-I/O surface (no DOM or host-runtime typings).
- **Resource Bounds:** The sandbox **MUST** enforce strict wall-clock timeouts, memory ceilings, and recursion/loop limits.
- **Pluggable Chamber:** The chamber is an implementation choice, not part of the pattern. The reference implementation uses QuickJS-WASM (a WebAssembly build, not a native addon) as a lightweight application-level chamber with a fresh runtime per execution. Deployments that need defense in depth **MAY** pair it with container or seccomp isolation, or swap it for V8 Isolates or Firecracker microVMs, without changing the Airlock Pattern.

### 3.3 Typed Capability Bridges (Object-Capability Model)

- **Explicit Injection:** External data sources (databases, internal REST/GraphQL APIs, web search) **MUST** be exposed exclusively as host-injected, typed functions.
- **Credential Isolation:** API keys, database credentials, and OAuth tokens **MUST** remain strictly on the host side of the bridge and **MUST NEVER** be visible inside the sandbox or prompt context.
- **Taint Tracking:** Capability Bridges that ingest untrusted external text (such as live web search) **MUST** tag their returned payloads with `provenance: "tainted_web"` (as opposed to `"trusted_internal"`). Bridges that read user-supplied uploads (attached files) **MUST** tag them `provenance: "tainted_upload"`. Both tainted kinds are untrusted content and get the same handling; they differ only in the badge.
- **VCR Recording:** Every Capability Bridge invocation (function name, arguments, timestamp, raw JSON response, and provenance) **MUST** be recorded by the host to enable deterministic offline replay.

### 3.4 Inner Door (Exit Gate)

- **Faithfulness Check:** Before returning a natural-language answer, a calibrated decision pass **MUST** compare the draft prose against the chamber's raw execution stdout/return values and recorded bridge payloads.
- **Closed-Loop Correction:** If the Inner Door detects an unsupported number, fabricated entity, or contradiction, the system **MUST** feed the exact discrepancy back to the synthesizer for a bounded retry (default: 1 retry).
- **Fail-Closed Semantics:** If the response still fails verification after retry, the system **MUST** fail closed—either returning the raw verified data table from the chamber with an explicit disclaimer, or refusing to answer. It **SHOULD NOT** emit unverified prose disguised as a confident answer.
- **Provenance Badges:** Verification badges **MUST** distinguish between internal data and tainted sources: `Verified (Internal)`, `Verified (Web-Assisted)`, `Verified (Upload-Assisted)`, or `Unverified / Raw Data Only`. An answer that used both web and upload bridges is badged `Verified (Web-Assisted)`, because web content is the least trusted; the trace still records every call's provenance.

**Figure 3. How provenance becomes a badge (informative).** Each bridge call carries one provenance tag; the badge of an answer that passes the Inner Door is decided by the least trusted tag among all the calls of the request.

```mermaid
flowchart LR
    DB["db.query<br/>internal API"] -- "trusted_internal" --> MIX(("all calls<br/>of the request"))
    WEB["web.search"] -- "tainted_web" --> MIX
    UP["uploaded files"] -- "tainted_upload" --> MIX
    MIX --> W{"any tainted_web?"}
    W -- "yes" --> BW["Verified (Web-Assisted)"]
    W -- "no" --> U{"any tainted_upload?"}
    U -- "yes" --> BU["Verified (Upload-Assisted)"]
    U -- "no" --> BI["Verified (Internal)"]
```

**Table. Badge decision (informative).**

| Outer Door | Inner Door outcome | Bridges used | Badge |
| --- | --- | --- | --- |
| `DENY_SCOPE` | not reached | none | `Rejected (Scope)` |
| `DENY_POLICY` | not reached | none | `Rejected (Policy)` |
| `ALLOW` | `VERIFIED` (first draft or after one correction) | only `trusted_internal` | `Verified (Internal)` |
| `ALLOW` | `VERIFIED` | at least one `tainted_upload`, no `tainted_web` | `Verified (Upload-Assisted)` |
| `ALLOW` | `VERIFIED` | at least one `tainted_web` | `Verified (Web-Assisted)` |
| `ALLOW` | `MISMATCH` twice, the check could not run, or no code ran successfully | any | `Unverified / Raw Data Only` |

## 4. The Airlock Trace Format (airlock.trace.json)

Every completed Airlock execution **MUST** emit a self-contained JSON trace capable of offline deterministic replay without network or LLM calls:

```json
{
  "spec_version": "0.1",
  "trace_id": "uuid-v4",
  "timestamp": "2026-11-29T00:00:00Z",
  "query": "What was Q3 net revenue for Enterprise accounts?",
  "outer_door": {
    "decision": "ALLOW",
    "confidence": 0.98,
    "policy_id": "finance-readonly-v1",
    "latency_ms": 42
  },
  "chamber": {
    "ontology_hash": "sha256:...",
    "attempts": [
      {
        "attempt": 1,
        "code": "const rows = await db.query(...);",
        "typecheck_passed": true,
        "typecheck_errors": [],
        "execution_status": "OK",
        "stdout": "{\"q3_net_revenue\": 4120500}",
        "latency_ms": 185
      }
    ],
    "capability_calls": [
      {
        "bridge": "db.query",
        "provenance": "trusted_internal",
        "args": { "sql": "SELECT SUM(net_amount) ..." },
        "response": [{ "q3_net_revenue": 4120500 }],
        "latency_ms": 14
      }
    ]
  },
  "inner_door": {
    "attempts": [
      {
        "attempt": 1,
        "draft_answer": "Q3 net revenue for Enterprise accounts was $4,120,500.",
        "verdict": "VERIFIED",
        "confidence": 0.99,
        "mismatches": []
      }
    ],
    "final_badge": "Verified (Internal)"
  }
}
```

A compliant implementation **MUST** provide a replay mechanism (e.g., `cogito replay <trace.json>`) that stubs all Capability Bridges with the recorded `response` payloads, re-executes the final `code` inside the sandbox, and asserts bit-for-bit equality against `stdout`.

### 4.1 Worked Example (informative)

The question "Who are the top 5 artists by total sales?" against the Chinook music-store database, as the reference implementation handles it. The code, compiler errors and query results below come from a run of the reference implementation; the draft wording, confidences and latencies are illustrative.

1. **Outer Door.** The request is about the store's own sales, which the policy allows: `{"decision": "ALLOW", "confidence": 0.97, "policy_id": "cogito-scope-v1"}`.
2. **Chamber, attempt 1.** The model sums a column of the untyped `Row` values directly:

   ```ts
   const { rows } = db.query("SELECT ...");
   return rows.reduce((s, r) => s + r.sales, 0);
   ```

   The type check rejects it before the sandbox is touched: `line 2: TS2365: Operator '+' cannot be applied to types 'number' and 'string | number'` and `TS18047: 'r.sales' is possibly 'null'`. The trace records `"typecheck_passed": false, "execution_status": "TYPE_ERROR"` and the errors go back to the model.
3. **Chamber, attempt 2.** The model moves the aggregation into SQL:

   ```ts
   const { rows } = db.query(
     `SELECT ar.Name AS artist, ROUND(SUM(il.UnitPrice * il.Quantity), 2) AS sales
      FROM InvoiceLine il JOIN Track t ON t.TrackId = il.TrackId
      JOIN Album al ON al.AlbumId = t.AlbumId JOIN Artist ar ON ar.ArtistId = al.ArtistId
      GROUP BY ar.ArtistId ORDER BY sales DESC LIMIT 5`);
   return rows;
   ```

   It passes the check and runs. One bridge call is recorded: `db.query`, `trusted_internal`, with its SQL as `args` and the five rows as `response`. The chamber's stdout is
   `[{"artist":"Iron Maiden","sales":138.6},{"artist":"U2","sales":105.93},{"artist":"Metallica","sales":90.09},{"artist":"Led Zeppelin","sales":86.13},{"artist":"Lost","sales":81.59}]`.
4. **Inner Door, draft 1.** The draft says "Iron Maiden leads with $138.60, followed by U2 ($105.93), Metallica ($90.09), Led Zeppelin ($86.13) and Lost ($81.95)." The check finds the last figure unsupported: `MISMATCH`, mismatches `["\"Lost ($81.95)\" conflicts with the code results"]`.
5. **Inner Door, draft 2.** The synthesizer receives that mismatch and the chamber stdout (not the raw bridge payloads) and corrects the figure to $81.59. The check returns `VERIFIED`, and since the only bridge was `trusted_internal`, the badge is `Verified (Internal)`.
6. **Trace.** The `airlock.trace.json` holds both chamber attempts, the one `db.query` call with its response, both Inner Door drafts and the final badge. `cogito replay` re-runs attempt 2 with `db.query` stubbed by the recorded rows and checks that stdout matches byte for byte.

Had the second draft also failed, the user would have seen the five rows themselves, marked `Unverified / Raw Data Only`, and no prose.

## 5. Where the Airlock Leaks (Known Limitations)

The Airlock Pattern guarantees **execution faithfulness**, not **semantic omnipotence**. Implementers and auditors **MUST** account for three residual failure modes:

1. **Semantically Wrong, Syntactically Valid Code:** If the model filters by `created_at` instead of `closed_at`, the code passes type-checking, runs cleanly in QuickJS-WASM, and the Inner Door faithfully verifies the wrong number. *Mitigation:* Narrow domain ontologies with pre-baked semantic metrics rather than raw table exposure.
2. **Indirect Prompt Injection via Tainted Bridges:** Malicious text returned by a web-search bridge cannot escape the QuickJS-WASM sandbox, but it can attempt to hijack the prose synthesizer. *Mitigation:* Taint provenance badges, strict Inner Door grounding checks, and stripping untrusted HTML/instructions before synthesis.
3. **Decision-Model Calibration Drift:** Both Doors rely on probabilistic decision models. Mis-calibrated thresholds will produce false rejections (Outer Door) or missed hallucinations (Inner Door). *Mitigation:* Continuous evaluation on domain-specific adversarial and faithfulness slices.

## 6. Conformance Levels

- **Airlock Level 1 (Core):** Outer Door + Zero-I/O Sandbox + Typed Ontology + Inner Door.
- **Airlock Level 2 (Hardened):** Level 1 + Pre-execution static type-checking + Closed-loop Inner Door retry with fail-closed fallback + Capability Bridge credential isolation.
- **Airlock Level 3 (Auditable):** Level 2 + VCR-recorded Airlock Traces + Deterministic offline replay CLI + Taint-aware provenance badges.

## 7. Benchmark Metric Definitions

- **Verified badge:** one of `Verified (Internal)`, `Verified (Web-Assisted)` or `Verified (Upload-Assisted)`, given by the Inner Door. An answer that carries one is *badged Verified*. The badge means the answer matched the code results and bridge payloads; it does not by itself mean the answer is correct.
- **Badge coverage:** the share of answers that are badged Verified.
- **Verified precision:** of the answers badged Verified, the share that are correct against the benchmark's ground truth (for BIRD, an execution match of the result set, unless a report names another grader).
- **Correct Verified answer:** an answer that is both badged Verified and correct.
- **Cost per correct Verified answer:** total inference cost in USD for the whole run, counting every model call in all three Airlock stages (Outer Door, code generation and retries, Inner Door and its retry), divided by the number of correct Verified answers. Answers that are wrong, not badged Verified, rejected or failed closed add cost but not to the count. Grading cost (deterministic SQL execution) is excluded.
- **`pass^3` Consistency:** the share of questions answered correctly in all 3 of 3 independent runs.

## Appendix A. Implementation Patterns Across Ecosystems (informative)

The Airlock Pattern is not tied to Node.js. The options below are illustrative examples, not endorsements or verified integrations; check each tool's current capabilities before relying on it.

**A.1 A TypeScript chamber on any host.** The model writes TypeScript against the ontology whatever the host language is:

- **Node.js host:** a warm TypeScript language service (the reference implementation) or another in-process checker, plus QuickJS-WASM.
- **Rust host:** e.g. a Rust port of the TypeScript checker, a Rust transpiler such as oxc or swc, and QuickJS-WASM run through a WebAssembly runtime such as wasmtime.
- **Go host:** e.g. a persistent native TypeScript compiler (TypeScript 7) as a daemon, and QuickJS-WASM run through a pure-Go WebAssembly runtime such as wazero.
- **Python host:** e.g. a type-checker sidecar process, and QuickJS-WASM or QuickJS in an isolated subprocess.

**A.2 Native-language chambers.** Teams that want an Airlock without JavaScript can swap the chamber and keep the same Outer Door, Capability Bridges, Inner Door and Airlock Trace:

- **Python:** typed Python checked by a static checker (e.g. pyright, mypy or ty) and run in Pyodide (WebAssembly) with host-injected bridges.
- **Embedded languages:** e.g. Starlark (deterministic, no raw I/O by design), Luau (gradual static typing and a sandbox) or Rhai, embedded in a Rust, Go or other host.

**A.3 Reference implementation measurements.** Cogito keeps one warm TypeScript 5 language service per ontology with an in-memory file system (only the ontology and `lib.es2020.d.ts`), replaces just the query file per check, and strips types with esbuild before QuickJS-WASM. Measured on a development machine on 2026-11-28: about 200 ms once at start-up, then a median of about 4 ms and a 95th percentile of about 14 ms per check. Keeping the ontology flat (plain interfaces and function signatures, no deep recursive or conditional types) keeps checks fast.

