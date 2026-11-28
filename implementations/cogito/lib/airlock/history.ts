// Keeps the model's memory in line with what the user saw. When the Inner Door replaces a draft (a corrected
// answer, or the raw data after failing closed), the chat replay already shows the replacement (the CopilotKit
// runner stores the events after the middlewares), but Mastra memory stored the model's own draft. This rewrites
// the final text of that stored assistant message, so the next turn's model sees the answer the user saw.
// Mastra may persist the message just after the run ends, so the rewrite retries a few times until the draft is there.

type Part = { type: string; text?: string; [k: string]: unknown };
export type StoredMessage = { id: string; role: string; content: { format?: number; parts: Part[]; content?: string; [k: string]: unknown } };
export type MemoryLike = {
  recall(args: { threadId: string; resourceId?: string }): Promise<{ messages: StoredMessage[] }>;
  updateMessages(args: { messages: (Partial<StoredMessage> & { id: string })[] }): Promise<unknown>;
};

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The final answer is the run of text parts after the message's last non-text part (a tool call, a step start).
 * Returns the message with that run replaced by one text part, or null if the run isn't the draft.
 */
export function rewriteFinalText(msg: StoredMessage, draft: string, finalText: string): StoredMessage | null {
  const parts = msg.content?.parts ?? [];
  let start = parts.length;
  while (start > 0 && parts[start - 1].type === "text") start--;
  if (start === parts.length) return null;
  const tail = parts.slice(start).map((p) => p.text ?? "").join("");
  if (norm(tail) !== norm(draft)) return null;
  const next: StoredMessage = { ...msg, content: { ...msg.content, parts: [...parts.slice(0, start), { type: "text", text: finalText }] } };
  if (typeof msg.content.content === "string") next.content.content = finalText;
  return next;
}

export async function saveShownAnswer(
  mem: MemoryLike,
  args: { threadId: string; resourceId?: string; draft: string; finalText: string },
  opts: { retries?: number; delayMs?: number } = {},
): Promise<boolean> {
  const retries = opts.retries ?? 6;
  const delay = opts.delayMs ?? 500;
  for (let i = 0; i <= retries; i++) {
    const { messages } = await mem.recall({ threadId: args.threadId, resourceId: args.resourceId });
    // Only this turn: assistant messages after the last user message, newest first.
    const lastUser = messages.map((m) => m.role).lastIndexOf("user");
    for (const m of messages.slice(lastUser + 1).reverse()) {
      if (m.role !== "assistant") continue;
      const next = rewriteFinalText(m, args.draft, args.finalText);
      if (next) {
        await mem.updateMessages({ messages: [{ id: next.id, content: next.content }] });
        return true;
      }
    }
    if (i < retries) await new Promise((r) => setTimeout(r, delay));
  }
  return false;
}
