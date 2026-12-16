// The Inner Door as an AG-UI middleware. Tool calls, reasoning and state stream live; only the turn's final
// answer text is held back. Text that is followed by a tool call was a preamble ("Let me look that up"), so it
// is released as soon as the tool call starts. At RUN_FINISHED whatever text is still held is the draft answer:
// if the turn ran code, the Inner Door checks it and the user gets the verified draft, the corrected draft, or the
// raw chamber output (fail closed). A turn that ran no code (greetings, refusals) passes through unchanged.
import { Observable, type Subscription } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { airlockConfig, type CogitoConfig } from "./config";
import { defaultSynthesize, defaultVerify, runInnerDoor, type InnerDoorOutcome, type Synthesize, type Verify } from "./inner-door";
import { airlockStore, type AirlockTurn } from "./store";
import { currentTurnBudget, withTurnBudget } from "../turn-budget";
import { buildTrace, writeTrace, type AirlockTrace } from "./trace";
import { saveShownAnswer, type MemoryLike } from "./history";
import { ontologyHash } from "../chamber/typecheck";
import { bindingTypes } from "../bindings";
import { lastUserTurns } from "../guardrails/precheck";
import { turnIndex } from "../metrics/turn";
import { step } from "../tracing/langfuse";

const TEXT = new Set<string>([EventType.TEXT_MESSAGE_START, EventType.TEXT_MESSAGE_CONTENT, EventType.TEXT_MESSAGE_END, EventType.TEXT_MESSAGE_CHUNK]);
type TextEvent = BaseEvent & { messageId?: string; delta?: string; role?: string };

export type InnerDoorDeps = {
  config?: () => Pick<CogitoConfig, "enableInnerDoor" | "maxVerifyRetries">;
  verify?: Verify;
  synthesize?: Synthesize;
  /** Saves the turn's badge; null clears an old one (the turn ran no code this time). */
  save?: (t: AirlockTurn | null, input: RunAgentInput) => void;
  /** Rewrites the stored draft to what the user saw, when the Inner Door replaced it (see history.ts). */
  remember?: (args: { threadId: string; resourceId: string; draft: string; finalText: string }) => Promise<unknown>;
  /** Called with the outcome (the trace recorder in Phase 4 listens here). */
  onOutcome?: (o: InnerDoorOutcome | null, input: RunAgentInput) => void;
};

export function innerDoorMiddleware(owner: string, deps: InnerDoorDeps = {}) {
  const config = deps.config ?? airlockConfig;
  const save = deps.save ?? ((t, input) => {
    try {
      if (t) airlockStore().save(owner, input.threadId, input.runId, t);
      else airlockStore().clear(owner, input.threadId, turnIndex(input));
    } catch (e) { console.error("[airlock] save failed:", (e as Error).message); }
  });
  const remember = deps.remember ?? (async (args: { threadId: string; resourceId: string; draft: string; finalText: string }) => {
    const { memory } = await import("../storage");
    return saveShownAnswer(memory as unknown as MemoryLike, args);
  });
  return (input: RunAgentInput, next: AbstractAgent) =>
    new Observable<BaseEvent>((sub) => {
      const cfg = config();
      if (!cfg.enableInnerDoor) {
        const inner = next.run(input).subscribe(sub);
        return () => inner.unsubscribe();
      }
      const turn = currentTurnBudget();
      let held: TextEvent[] = [];
      let finishing: Promise<void> | undefined;
      let closed = false;
      const release = () => { for (const e of held) sub.next(e); held = []; };

      const finish = async (finished: BaseEvent) => {
        const attempts = turn?.chamber?.attempts ?? [];
        const draft = held.filter((e) => typeof e.delta === "string").map((e) => e.delta).join("").trim();
        if (attempts.length === 0 || !draft) {
          release();
          if (turn) turn.innerDoor = null;
          save(null, input);
          deps.onOutcome?.(null, input);
        } else {
          const outcome = await step("Inner Door", "guardrail", { draft }, () => runInnerDoor(
            { question: lastUserTurns(input.messages as { role: string; content?: unknown }[]).message, draft, attempts, calls: turn?.chamber?.calls ?? [] },
            { verify: deps.verify ?? defaultVerify, synthesize: deps.synthesize ?? defaultSynthesize, maxVerifyRetries: cfg.maxVerifyRetries },
          )).catch((e): InnerDoorOutcome => {
            console.error("[airlock] inner door failed:", (e as Error).message);
            return { finalText: "", badge: "Unverified / Raw Data Only", attempts: [], failedClosed: "unavailable", unavailable: "error" };
          });
          if (closed) return;
          const messageId = held.find((e) => e.messageId)?.messageId ?? crypto.randomUUID();
          held = [];
          const text = outcome.finalText || "I couldn't verify this answer, and there is no raw data to show.";
          sub.next({ type: EventType.TEXT_MESSAGE_CHUNK, messageId, role: "assistant", delta: text } as BaseEvent);
          if (text !== draft) {
            // In the background: the user never waits for the memory write.
            remember({ threadId: input.threadId, resourceId: owner, draft, finalText: text })
              .then((ok) => { if (!ok) console.warn("[airlock] couldn't save the shown answer to memory (draft not found)"); })
              .catch((e) => console.error("[airlock] memory rewrite failed:", (e as Error).message));
          }
          if (turn) turn.innerDoor = outcome;
          save({
            turn: turnIndex(input), badge: outcome.badge, attempts: outcome.attempts,
            ...(turn?.traceId ? { traceId: turn.traceId } : {}), ...(outcome.failedClosed ? { failedClosed: outcome.failedClosed } : {}),
          }, input);
          deps.onOutcome?.(outcome, input);
        }
        if (closed) return;
        sub.next(finished);
      };

      const inner: Subscription = next.run(input).subscribe({
        next: (e) => {
          if (finishing) return; // nothing should follow RUN_FINISHED; ignore stragglers
          if (TEXT.has(e.type)) { held.push(e as TextEvent); return; }
          if (e.type === EventType.TOOL_CALL_START) release();
          if (e.type === EventType.RUN_FINISHED) { finishing = finish(e); return; }
          sub.next(e);
        },
        error: (err) => { release(); sub.error(err); },
        complete: () => {
          if (!finishing) { release(); sub.complete(); return; }
          finishing.then(() => { if (!closed) sub.complete(); }, (err) => { if (!closed) sub.error(err); });
        },
      });
      return () => { closed = true; inner.unsubscribe(); };
    });
}

// ---------- the Airlock Trace recorder ----------

export type TraceDeps = {
  write?: (trace: AirlockTrace) => void;
  ontology?: () => string;
  now?: () => Date;
};

/**
 * Outermost Airlock middleware: opens the turn's state (shared with the Outer Door, the chamber and the Inner Door),
 * and when the run finishes writes the Airlock Trace (SPEC 4) just before RUN_FINISHED reaches the client.
 */
export function airlockTraceMiddleware(deps: TraceDeps = {}) {
  const write = deps.write ?? ((t: AirlockTrace) => { writeTrace(t); });
  const ontology = deps.ontology ?? bindingTypes;
  const now = deps.now ?? (() => new Date());
  return (input: RunAgentInput, next: AbstractAgent) =>
    new Observable<BaseEvent>((sub) => {
      const started = now();
      let inner: Subscription | undefined;
      let written = false;
      withTurnBudget(() => {
        const turn = currentTurnBudget()!;
        turn.traceId = crypto.randomUUID();
        const flush = () => {
          if (written) return;
          written = true;
          try {
            write(buildTrace({
              traceId: turn.traceId!, timestamp: started, query: lastUserTurns(input.messages as { role: string; content?: unknown }[]).message,
              outerDoor: turn.outerDoor, ontologyHash: ontologyHash(ontology()), chamber: turn.chamber, innerDoor: turn.innerDoor,
            }));
          } catch (e) {
            console.error("[airlock] trace write failed:", (e as Error).message);
          }
        };
        inner = next.run(input).subscribe({
          next: (e) => { if (e.type === EventType.RUN_FINISHED) flush(); sub.next(e); },
          error: (err) => { flush(); sub.error(err); },
          complete: () => { flush(); sub.complete(); },
        });
      });
      return () => inner?.unsubscribe();
    });
}
