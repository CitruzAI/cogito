# Langfuse tracing: design

**Why:** open any chat turn in Langfuse and see what each step did, what it cost, and why it got its badge.
Approved by Kamal on 16 Dec 2026, with full content.

## What a trace holds

One trace per turn, grouped by chat (`session.id` = thread id) and browser session (`user.id`).

| Observation | Type | Holds |
|---|---|---|
| Turn (root) | agent | the question, the answer the user saw, Airlock trace id, badge, Outer Door decision |
| Outer Door | guardrail | the verdict; its scope-check call is nested |
| Main LLM | generation | prompt, output, tokens, the cost OpenRouter reported |
| run_code | tool | the code, then its result or type errors |
| Inner Door | guardrail | drafts, mismatches, badge; its check and any rewrite are nested |

The badge is also a categorical score named `badge`, so traces can be filtered by it.

## Rules

- Off unless `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are both set. `LANGFUSE_BASE_URL` picks the server.
- Tracing never changes, delays or fails a turn. Errors are logged without keys or content.
- Traces are sent at the end of each turn, because the Railway service sleeps when idle.
- API keys and image bytes are never sent. Images become a placeholder.
- Airlock Trace files stay as they are.

## Approaches

1. **Langfuse SDK at cogito's existing seams (picked):** covers the whole turn, including the scope check, the Inner Door and the final answer.
2. **`@mastra/langfuse` exporter:** less code, but it only sees the Mastra agent, so both doors and the badge are missing.

## Not included

Langfuse prompt management, datasets and evals; the standalone "Check this answer" button, which runs outside a turn.
