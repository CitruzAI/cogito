"use client";

import { useState } from "react";
import { useAgent, useCopilotKit } from "@copilotkit/react-core/v2";

/** Send a prompt as if the user typed it (used by Try these and by the refusal card's suggestions). */
export function useSendPrompt() {
  const { agent } = useAgent({ agentId: "assistant" });
  const { copilotkit } = useCopilotKit();
  const [busy, setBusy] = useState(false);
  const running = busy || agent.isRunning;
  async function send(prompt: string) {
    if (running) return false;
    setBusy(true);
    try {
      agent.addMessage({ id: crypto.randomUUID(), role: "user", content: prompt });
      await copilotkit.runAgent({ agent });
    } finally {
      setBusy(false);
    }
    return true;
  }
  return { send, running };
}
