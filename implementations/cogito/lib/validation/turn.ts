// Pure helpers (shared by the client and tests): find the run_code outputs that belong to an answer.
import { parseRefusal } from "../scope";
import type { Provenance } from "../airlock/badges";
type ToolCall = { id: string; function?: { name?: string } };
export type ChatMessage = { id: string; role: string; content?: unknown; toolCalls?: ToolCall[]; toolCallId?: string };

export const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p: any) => (typeof p === "string" ? p : p?.type === "text" ? p.text ?? "" : "")).join("")
      : "";

export type Turn = { question: string; answer: string; outputs: string[] };

/**
 * For an assistant message, return its turn if it is the *final* answer of that turn (no later
 * assistant text before the next user message) and the turn ran code. Otherwise null.
 */
export function turnFor(messageId: string, messages: ChatMessage[]): Turn | null {
  const i = messages.findIndex((m) => m.id === messageId);
  if (i < 0 || messages[i].role !== "assistant") return null;
  const answer = textOf(messages[i].content).trim();
  if (!answer || parseRefusal(answer)) return null; // refusals are never fact-checked
  for (let j = i + 1; j < messages.length && messages[j].role !== "user"; j++) {
    if (messages[j].role === "assistant" && textOf(messages[j].content).trim()) return null;
  }
  let start = i;
  while (start > 0 && messages[start - 1].role !== "user") start--;
  const question = start > 0 ? textOf(messages[start - 1].content) : "";
  const ids = new Set<string>();
  for (let k = start; k <= i; k++) for (const c of messages[k].toolCalls ?? []) if (c.function?.name === "run_code") ids.add(c.id);
  const outputs = messages
    .slice(start, i + 1)
    .filter((m) => m.role === "tool" && m.toolCallId && ids.has(m.toolCallId))
    .map((m) => textOf(m.content))
    .filter(Boolean);
  return outputs.length ? { question, answer, outputs } : null;
}

/** Provenance of a turn's run_code outputs as the client sees them: web sources mean tainted web data. */
export function outputProvenance(outputs: string[]): Provenance[] {
  return outputs.map((o) => {
    try {
      const r = JSON.parse(o) as { sources?: unknown[] };
      return Array.isArray(r.sources) && r.sources.length ? "tainted_web" : "trusted_internal";
    } catch { return "trusted_internal"; }
  });
}
