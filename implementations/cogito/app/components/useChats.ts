"use client";

// The browser's chat list and which chat is open. The last chat is remembered in localStorage and reopened on load
// (if it is still in the list); "New chat" starts a fresh thread.
import { useCallback, useEffect, useRef, useState } from "react";
import { useAgent, UseAgentUpdate } from "@copilotkit/react-core/v2";

export type ChatSummary = { id: string; title: string; updatedAt: string };

const LAST = "cogito.lastChat";
const read = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const write = (id: string | null) => { try { id ? localStorage.setItem(LAST, id) : localStorage.removeItem(LAST); } catch { /* private mode */ } };

async function fetchChats(): Promise<ChatSummary[]> {
  try {
    const r = await fetch("/api/chats", { cache: "no-store" });
    return r.ok ? ((await r.json()) as { chats: ChatSummary[] }).chats : [];
  } catch { return []; }
}

/** Chat selection state, owned by AppShell (outside CopilotChat, so it survives remounting the chat). */
export function useChatSelection() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  // undefined: CopilotChat mints a new thread; a string: reopen that chat. `ready` waits for the first list.
  const [threadId, setThreadId] = useState<string | undefined>(undefined);
  const [chatKey, setChatKey] = useState(0);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => { setChats(await fetchChats()); }, []);

  useEffect(() => {
    void fetchChats().then((list) => {
      setChats(list);
      const last = read();
      if (last && list.some((c) => c.id === last)) setThreadId(last);
      setReady(true);
    });
  }, []);

  const open = useCallback((id: string) => { write(id); setThreadId(id); setChatKey((k) => k + 1); }, []);
  const startNew = useCallback(() => { write(null); setThreadId(undefined); setChatKey((k) => k + 1); }, []);
  return { chats, threadId, chatKey, ready, open, startNew, refresh };
}

/**
 * Inside the chat: clears the shared agent's messages whenever another chat is opened or a new one started (the agent
 * outlives the remounted chat view, so without this the old messages stay on screen), remembers the open thread once
 * it has messages, and refreshes the list when a run ends.
 */
export function ChatTracker({ onRunEnd, chatKey }: { onRunEnd: () => void; chatKey: number }) {
  const { agent } = useAgent({ agentId: "assistant", updates: [UseAgentUpdate.OnRunStatusChanged, UseAgentUpdate.OnMessagesChanged] });
  const wasRunning = useRef(false);
  const lastKey = useRef(chatKey);
  useEffect(() => {
    if (lastKey.current === chatKey) return;
    lastKey.current = chatKey;
    if (!agent.isRunning) { agent.setMessages([]); agent.setState({}); }
  }, [chatKey, agent]);
  const hasMessages = agent.messages.length > 0;
  useEffect(() => { if (hasMessages && agent.threadId) write(agent.threadId); }, [hasMessages, agent.threadId]);
  useEffect(() => {
    if (wasRunning.current && !agent.isRunning) onRunEnd();
    wasRunning.current = agent.isRunning;
  }, [agent.isRunning, onRunEnd]);
  return null;
}
