// Pure helpers for the response metrics shown next to Copy (shared by the client and tests).
import type { CallCost, TurnMetrics } from "./turn";

type Msg = { id: string; role: string; content?: unknown };
const hasText = (c: unknown) =>
  typeof c === "string"
    ? c.trim().length > 0
    : Array.isArray(c) && c.some((p: { type?: string; text?: unknown }) => p?.type === "text" && String(p.text ?? "").trim());

/**
 * The turn an assistant message belongs to (1 = answer to the first user message), but only when it is the last
 * assistant message with text before the next user message, so each turn shows its figures once, on its final answer.
 */
export function finalAnswerTurn(messageId: string, messages: Msg[]): number | null {
  const i = messages.findIndex((m) => m.id === messageId);
  if (i < 0 || messages[i].role !== "assistant" || !hasText(messages[i].content)) return null;
  for (let j = i + 1; j < messages.length && messages[j].role !== "user"; j++) {
    if (messages[j].role === "assistant" && hasText(messages[j].content)) return null;
  }
  const turn = messages.slice(0, i).filter((m) => m.role === "user").length;
  return turn > 0 ? turn : null;
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  return `${m}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** "$0.0031": four decimals under a cent, three under a dollar; "<$0.0001" for tiny non-zero costs. */
export function formatUsd(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export type ExtraCost = { label: string; model?: string; costUsd: number | null; note?: string };

const SKIP_REASON: Record<string, string> = { timeout: "timed out", http: "returned an error", network: "couldn't be reached", bad_response: "gave an unreadable answer" };

/**
 * The label ("12.4s · $0.0031", with "~" when a cost is missing), the per-model tooltip, and a warning when a
 * safety step was skipped (today only the scope check failing open).
 */
export function describeMetrics(m: TurnMetrics, extra: ExtraCost[] = []): { label: string; title: string; warning?: { label: string; title: string } } {
  const calls: (CallCost | ExtraCost)[] = [...m.calls, ...extra];
  let total = 0;
  let missing = false;
  for (const c of calls) { if (c.costUsd == null) missing = true; else total += c.costUsd; }
  const cost = `${missing ? "~" : ""}${formatUsd(total)}`;
  const label = `${formatDuration(m.durationMs)} · ${cost}`;

  // Grouped by step and model ("Main LLM · z-ai/glm-5.3 × 3: $0.0028").
  const groups = new Map<string, { n: number; cost: number; missing: boolean; note?: string }>();
  for (const c of calls) {
    const key = `${c.label}${c.model ? ` · ${c.model}` : ""}`;
    const g = groups.get(key) ?? { n: 0, cost: 0, missing: false };
    g.n++;
    if (c.costUsd == null) g.missing = true; else g.cost += c.costUsd;
    if ("note" in c && c.note) g.note = c.note;
    if ("skipped" in c && c.skipped) g.note = `didn't complete: ${c.skipped}, not counted`;
    groups.set(key, g);
  }
  const lines = [`Response time ${formatDuration(m.durationMs)}, from your message to the last word`];
  for (const [key, g] of groups) {
    const price = g.missing ? (g.cost > 0 ? `${formatUsd(g.cost)} + cost not reported` : "cost not reported") : formatUsd(g.cost);
    lines.push(`${key}${g.n > 1 ? ` × ${g.n}` : ""}: ${price}${g.note ? ` (${g.note})` : ""}`);
  }
  if (!calls.length) lines.push("No model calls");
  if (missing) lines.push("~ means at least one call's cost wasn't reported, so the total is a lower bound");
  else if (calls.length) lines.push("Costs as reported by OpenRouter");
  const skipped = m.calls.find((c) => c.label === "Scope check" && c.skipped);
  const warning = skipped
    ? {
      label: "Scope check skipped",
      title: `The scope check ${SKIP_REASON[skipped.skipped!] ?? "failed"}, so this message went through without it. The assistant's own rules still applied.`,
    }
    : undefined;
  return { label, title: lines.join("\n"), ...(warning ? { warning } : {}) };
}
