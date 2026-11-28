"use client";

// Fetches the response metrics of the current chat and serves them to each final answer's toolbar.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useAgent, UseAgentUpdate } from "@copilotkit/react-core/v2";
import type { TurnMetrics } from "@/lib/metrics/turn";
import { describeMetrics, type ExtraCost } from "@/lib/metrics/display";

const Ctx = createContext<Map<number, TurnMetrics>>(new Map());

export function TurnMetricsProvider({ children }: { children: ReactNode }) {
  const { agent } = useAgent({ agentId: "assistant", updates: [UseAgentUpdate.OnRunStatusChanged] });
  const threadId = agent.threadId;
  const running = agent.isRunning;
  const [byTurn, setByTurn] = useState<Map<number, TurnMetrics>>(new Map());
  const seq = useRef(0);

  useEffect(() => {
    // On load and whenever a run ends (the server saves the figures just before the run finishes).
    if (running || !threadId) return;
    const mine = ++seq.current;
    fetch(`/api/turns?threadId=${encodeURIComponent(threadId)}`)
      .then((r) => (r.ok ? r.json() : { turns: [] }))
      .then((j: { turns: TurnMetrics[] }) => {
        if (mine === seq.current) setByTurn(new Map(j.turns.map((t) => [t.turn, t])));
      })
      .catch(() => {});
  }, [threadId, running]);

  return <Ctx.Provider value={byTurn}>{children}</Ctx.Provider>;
}

export function useTurnMetrics(turn: number | null): TurnMetrics | undefined {
  const map = useContext(Ctx);
  return turn == null ? undefined : map.get(turn);
}

/** "12.4s · $0.0031", small and muted, with a per-model breakdown on hover. */
export function ResponseMeta({ metrics, extra }: { metrics: TurnMetrics; extra?: ExtraCost[] }) {
  const { label, title, warning } = describeMetrics(metrics, extra);
  return (
    <>
      <span className="response-meta" title={title} aria-label={title.replace(/\n/g, ". ")}>{label}</span>
      {warning ? <span className="response-warn" title={warning.title} aria-label={warning.title}>{warning.label}</span> : null}
    </>
  );
}
