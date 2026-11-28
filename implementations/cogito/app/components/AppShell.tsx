"use client";

import { useCallback, useEffect, useState } from "react";
import { CopilotChat, useRenderTool, type AttachmentsConfig } from "@copilotkit/react-core/v2";
import { z } from "zod";
import { SidePanel } from "./SidePanel";
import { RunCell, type RunResult } from "./RunCell";
import { normalizeRunResult } from "@/lib/run-result";
import { ThinkingHeader, TypingIndicator } from "./ChatSteps";
import { AssistantMessageWithCheck } from "./AnswerCheck";
import { CloseIcon, LogoutIcon, NewChatIcon, SidebarIcon } from "./Icons";
import { CogitoMark } from "./CogitoMark";
import { APP_NAME } from "@/lib/app-info";
import { Composer } from "./Composer";
import { UserMessageWithFiles } from "./UserMessage";
import { TurnMetricsProvider } from "./TurnMetrics";
import { ChatTracker, useChatSelection } from "./useChats";
import { ACCEPT, IMAGE_REJECTED, IMAGE_TOO_LARGE, isImage, isSupportedImage, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from "@/lib/files/limits";

function parse(result: unknown): RunResult | undefined {
  return normalizeRunResult(result) as RunResult | undefined;
}

function RunCodeRenderer() {
  useRenderTool({
    name: "run_code",
    parameters: z.object({ code: z.string() }),
    render: ({ status, parameters, result }) => (
      <RunCell running={status !== "complete"} code={parameters?.code ?? ""} result={status === "complete" ? parse(result) : undefined} />
    ),
  }, []);
  return null;
}

/** Uploads one attachment; the server parses and stores it and returns what the message part needs. */
async function uploadFile(file: File) {
  // Checked here too so a big photo fails at once instead of after the upload (the server checks again).
  if (isSupportedImage(file.name, file.type) && file.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE);
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/files", { method: "POST", body: form });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Upload failed. Please try again.");
  return {
    type: "url" as const,
    value: body.url as string,
    mimeType: (body.mime as string) || file.type || "application/octet-stream",
    metadata: { cogitoFileId: body.id as string, summary: body.summary as string },
  };
}

function uploadError(e: { reason: string; file: File; message: string }) {
  if (isImage(e.file.name, e.file.type) && !isSupportedImage(e.file.name, e.file.type)) return `${e.file.name}: ${IMAGE_REJECTED}`;
  if (e.reason === "file-too-large") return `${e.file.name} is over the ${MAX_FILE_BYTES / 1024 / 1024} MB limit.`;
  if (e.reason === "invalid-type") return `${e.file.name}: that file type isn't supported. Attach CSV, Excel (.xlsx), JSON, text, Markdown, PDF or an image (PNG, JPEG, WebP, GIF).`;
  return `${e.file.name}: ${e.message}`;
}

/**
 * Keeps --app-h at the visible viewport height, so the composer sits just above the on-screen keyboard on browsers
 * that overlay the keyboard instead of resizing the page (iOS Safari), and the page scrolls back if the browser moved it.
 */
function useVisibleHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      if (vv.scale > 1.01) return; // pinch-zoomed: leave the layout alone
      root.style.setProperty("--app-h", `${Math.round(vv.height)}px`);
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.style.removeProperty("--app-h");
    };
  }, []);
}

/** Everything inside the CopilotKit provider (also used by local design previews). */
export function AppShell() {
  const [drawer, setDrawer] = useState(false);
  const chats = useChatSelection();
  useVisibleHeight();
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  const onUploadFailed = useCallback((e: Parameters<NonNullable<AttachmentsConfig["onUploadFailed"]>>[0]) => setToast(uploadError(e)), []);
  const attachments: AttachmentsConfig = { enabled: true, accept: ACCEPT, maxSize: MAX_FILE_BYTES, maxConcurrentUploads: 3, onUpload: uploadFile, onUploadFailed };
  return (
    <TurnMetricsProvider>
      <RunCodeRenderer />
      <div className="layout">
        <SidePanel open={drawer} onClose={() => setDrawer(false)} chats={chats.chats} activeChat={chats.threadId}
          onOpenChat={(id) => { chats.open(id); setDrawer(false); }} onNewChat={() => { chats.startNew(); setDrawer(false); }} />
        <main>
          <header className="topbar">
            <button type="button" className="ghost icon menu" aria-label="Show example prompts" onClick={() => setDrawer(true)}>
              <SidebarIcon size={20} />
            </button>
            <span className="brand"><CogitoMark size={20} />{APP_NAME}</span>
            <button type="button" className="ghost new-chat" onClick={chats.startNew} aria-label="New chat"><NewChatIcon size={16} /><span className="label">New chat</span></button>
            <form method="post" action="/api/logout"><button type="submit" className="ghost"><LogoutIcon size={16} />Log out</button></form>
          </header>
          <div className="chat">
            {toast ? <div className="toast" role="alert"><span>{toast}</span><button type="button" className="ghost icon" aria-label="Dismiss" onClick={() => setToast(null)}><CloseIcon size={14} /></button></div> : null}
            {chats.ready ? <ChatTracker onRunEnd={chats.refresh} chatKey={chats.chatKey} /> : null}
            {chats.ready ? <CopilotChat
              key={chats.chatKey}
              threadId={chats.threadId}
              attachments={attachments}
              input={Composer}
              messageView={{
                userMessage: UserMessageWithFiles,
                cursor: TypingIndicator,
                assistantMessage: AssistantMessageWithCheck,
                reasoningMessage: { className: "think", header: ThinkingHeader, contentView: "think-body" },
              }}
              labels={{
                welcomeMessageText: "Ask about the music store, the weather, or any country.",
                chatInputPlaceholder: "Ask a question, or attach a file or image…",
                chatDisclaimerText: "Every answer comes from code you can open and read.",
              }}
            /> : null}
          </div>
        </main>
      </div>
    </TurnMetricsProvider>
  );
}
