// Opens one Langfuse trace per chat turn. It sits just inside the Airlock trace recorder, so the turn's state (Outer
// Door decision, badge, trace id) is there to read, and outside both doors, so it records what the user saw.
import { Observable, type Subscription } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { rejectedBadge } from "../airlock/badges";
import { lastUserTurns } from "../guardrails/precheck";
import { currentTurnBudget } from "../turn-budget";
import { cleanForTrace, langfuse, safely, TurnTrace, withTurnTrace, type Langfuse } from "./langfuse";

const TEXT = new Set<string>([EventType.TEXT_MESSAGE_CONTENT, EventType.TEXT_MESSAGE_CHUNK]);

export function langfuseMiddleware(owner: string, connection: () => Langfuse | null = langfuse) {
  return (input: RunAgentInput, next: AbstractAgent) =>
    new Observable<BaseEvent>((sub) => {
      const lf = connection();
      const trace = lf && safely(() => new TurnTrace(
        lf.start("Turn", { input: cleanForTrace(lastUserTurns(input.messages as { role: string; content?: unknown }[]).message) }),
        { sessionId: input.threadId, userId: owner },
      ));
      if (!lf || !trace) {
        const inner = next.run(input).subscribe(sub);
        return () => inner.unsubscribe();
      }

      const state = currentTurnBudget();
      const shown = new Map<string, string>(); // message id -> text, in the order the user saw them
      let ended = false;
      const end = (problem?: { level: "ERROR" | "WARNING"; statusMessage: string }) => {
        if (ended) return;
        ended = true;
        const badge = (state?.outerDoor && rejectedBadge(state.outerDoor.decision)) ?? state?.innerDoor?.badge;
        safely(() => {
          trace.end({
            output: cleanForTrace([...shown.values()].join("\n\n")),
            metadata: {
              run_id: input.runId,
              ...(state?.traceId ? { airlock_trace_id: state.traceId } : {}),
              ...(state?.outerDoor ? { outer_door: state.outerDoor } : {}),
              ...(badge ? { badge } : {}),
              ...(state?.innerDoor?.failedClosed ? { failed_closed: state.innerDoor.failedClosed } : {}),
            },
            ...(problem ? { ...problem, statusMessage: String(cleanForTrace(problem.statusMessage)) } : {}),
          });
        });
        if (badge) safely(() => lf.score(trace.root, { name: "badge", value: badge, dataType: "CATEGORICAL" }));
        // Sent now, in the background: the server may go to sleep once the chat is idle.
        void (async () => lf.flush())().catch((e) => console.error("[langfuse] sending failed:", String(cleanForTrace((e as Error)?.message ?? String(e)))));
      };

      let inner: Subscription | undefined;
      withTurnTrace(trace, () => {
        inner = next.run(input).subscribe({
          next: (e) => {
            if (TEXT.has(e.type)) {
              const { messageId = "", delta = "" } = e as BaseEvent & { messageId?: string; delta?: string };
              shown.set(messageId, (shown.get(messageId) ?? "") + delta);
            }
            if (e.type === EventType.RUN_ERROR) end({ level: "ERROR", statusMessage: (e as BaseEvent & { message?: string }).message ?? "run error" });
            if (e.type === EventType.RUN_FINISHED) end();
            sub.next(e);
          },
          error: (err) => { end({ level: "ERROR", statusMessage: (err as Error)?.message ?? String(err) }); sub.error(err); },
          complete: () => { end(); sub.complete(); },
        });
      });
      return () => { inner?.unsubscribe(); end({ level: "WARNING", statusMessage: "cancelled" }); };
    });
}
