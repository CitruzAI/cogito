// AG-UI middleware on the assistant: runs the pre-check and, for an out-of-scope message, answers with the
// canned refusal instead of starting the agent (so no model call with tools and no tool runs at all).
import { Observable, type Subscription } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { partialInstruction, partialNoteText, refusalText, type DeniedCategory } from "../scope";
import { withTurnBudget } from "../turn-budget";
import { MAX_CLASSIFIED_CHARS } from "./classifier";
import { lastUserTurns, precheck, type Verdict } from "./precheck";
import { classifierConfigFromEnv } from "./classifier";
import { scopeHealth } from "./health";
import { airlockConfig, type CogitoConfig } from "../airlock/config";
import { outerDoorDecision, POLICY_ID } from "../airlock/badges";
import { OUTER_DOOR_OFF } from "../airlock/trace";
import { currentTurnBudget } from "../turn-budget";
import { step } from "../tracing/langfuse";

export function refusalEvents(input: Pick<RunAgentInput, "threadId" | "runId">, category: DeniedCategory, messageId = crypto.randomUUID()): BaseEvent[] {
  const { threadId, runId } = input;
  return [
    { type: EventType.RUN_STARTED, threadId, runId },
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: refusalText(category) },
    { type: EventType.TEXT_MESSAGE_END, messageId },
    { type: EventType.RUN_FINISHED, threadId, runId },
  ] as BaseEvent[];
}

/** Plain reply for a message too long to scope-check fully (fail closed; see precheck.ts). */
export const TOO_LONG_TEXT = `That message is too long for me to read in one go (over ${MAX_CLASSIFIED_CHARS.toLocaleString("en-US")} characters, not counting repeats). Please shorten it or split it up.`;

export function textEvents(input: Pick<RunAgentInput, "threadId" | "runId">, text: string, messageId = crypto.randomUUID()): BaseEvent[] {
  const { threadId, runId } = input;
  return [
    { type: EventType.RUN_STARTED, threadId, runId },
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text },
    { type: EventType.TEXT_MESSAGE_END, messageId },
    { type: EventType.RUN_FINISHED, threadId, runId },
  ] as BaseEvent[];
}

/** Mixed message: the agent gets a scope note, and the user gets the decline note right after RUN_STARTED. */
export function partialInput(input: RunAgentInput, category: DeniedCategory): RunAgentInput {
  return { ...input, messages: [...input.messages, { id: `scope-${input.runId}`, role: "developer", content: partialInstruction(category) } as RunAgentInput["messages"][number]] };
}

/** The Outer Door. With `enableOuterDoor` off (an ablation) every message goes straight to the agent. */
export function scopeGuard(check: (messages: RunAgentInput["messages"]) => Promise<Verdict> = defaultCheck, log: (v: Verdict) => void = defaultLog, config: () => Pick<CogitoConfig, "enableOuterDoor"> = airlockConfig) {
  return (input: RunAgentInput, next: AbstractAgent) =>
    new Observable<BaseEvent>((sub) => {
      let inner: Subscription | undefined;
      let closed = false;
      // One search budget per agent run (= per user turn), shared by every run_code call in it.
      const pass = (category?: DeniedCategory) => {
        if (closed) return;
        if (!category) { inner = withTurnBudget(() => next.run(input).subscribe(sub)); return; }
        let noted = false;
        inner = withTurnBudget(() => next.run(partialInput(input, category)).subscribe({
          next: (e) => {
            sub.next(e);
            if (!noted && e.type === EventType.RUN_STARTED) {
              noted = true;
              const id = crypto.randomUUID();
              sub.next({ type: EventType.TEXT_MESSAGE_START, messageId: id, role: "assistant" } as BaseEvent);
              sub.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: id, delta: partialNoteText(category) } as BaseEvent);
              sub.next({ type: EventType.TEXT_MESSAGE_END, messageId: id } as BaseEvent);
            }
          },
          error: (err) => sub.error(err),
          complete: () => sub.complete(),
        }));
      };
      if (!config().enableOuterDoor) {
        const turn = currentTurnBudget();
        if (turn) turn.outerDoor = OUTER_DOOR_OFF;
        pass();
        return () => { closed = true; inner?.unsubscribe(); };
      }
      step("Outer Door", "guardrail", lastUserTurns(input.messages as { role: string; content?: unknown }[]), () => check(input.messages))
        .then((v) => {
          if (closed) return;
          log(v);
          // For the Airlock Trace (opened by the trace recorder outside this middleware, when there is one).
          const turn = currentTurnBudget();
          if (turn) {
            turn.outerDoor = {
              decision: outerDoorDecision(v.verdict), confidence: v.confidence ?? null,
              policy_id: POLICY_ID, latency_ms: v.ms, source: v.source,
            };
          }
          if (v.verdict === "deny" || v.verdict === "too_long") {
            for (const e of v.verdict === "deny" ? refusalEvents(input, v.category) : textEvents(input, TOO_LONG_TEXT)) sub.next(e);
            sub.complete();
          } else pass(v.verdict === "partial" ? v.category : undefined);
        })
        .catch(() => {
          // An unexpected guard error never blocks the assistant (prompt rules still apply).
          const turn = currentTurnBudget();
          if (turn) turn.outerDoor = { decision: "ALLOW", confidence: null, policy_id: POLICY_ID, latency_ms: 0, source: "fail_open" };
          pass();
        });
      return () => { closed = true; inner?.unsubscribe(); };
    });
}

const cfg = classifierConfigFromEnv();
const defaultCheck = (messages: RunAgentInput["messages"]) => precheck(messages as { role: string; content?: unknown }[], { cfg });
// Category and layer only: never the message text.
const defaultLog = (v: Verdict) => {
  if (scopeHealth.observe(v)) return; // counted and logged as a warning
  if (v.verdict !== "allow" || v.source === "low_confidence") console.log(`[guard] ${v.verdict}${"category" in v ? `:${v.category}` : ""} via ${v.source}${"reason" in v && v.reason ? ` (${v.reason})` : ""} ${v.ms}ms`);
};
