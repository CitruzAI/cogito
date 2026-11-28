"use client";

// The chat input: CopilotKit's composer with a paperclip (attachments) and a mic (on-device voice input).
import { createContext, useCallback, useContext, useEffect, useState, type ButtonHTMLAttributes, type ComponentProps } from "react";
import { CopilotChatInput } from "@copilotkit/react-core/v2";
import { useVoice, voiceSupported, type ModelState, type VoiceState } from "./voice/useVoice";
import { VOICE_DOWNLOAD_MB } from "./voice/config";
import { appendDictation } from "./voice/dictation";
import { MicIcon, PaperclipIcon, StopIcon } from "./Icons";

type InputProps = ComponentProps<typeof CopilotChatInput>;

const VoiceCtx = createContext<{ state: VoiceState; model: ModelState } | null>(null);

const MIC_TITLE = "Voice input (English only). Speech is turned into text on your device; audio never leaves your browser.";

function MicButton({ onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const v = useContext(VoiceCtx);
  const recording = v?.state.phase === "recording";
  const busy = v?.state.phase === "transcribing";
  return (
    <button
      type="button"
      className="composer-btn mic"
      data-state={v?.state.phase}
      aria-label={recording ? "Stop recording" : "Voice input"}
      aria-pressed={recording}
      title={recording ? "Stop and turn speech into text" : MIC_TITLE}
      onClick={onClick}
      disabled={disabled || busy}
    >
      {recording ? <StopIcon size={16} /> : <MicIcon size={18} />}
    </button>
  );
}

function PaperclipButton({ onAddFile, disabled }: { onAddFile?: () => void; disabled?: boolean }) {
  if (!onAddFile) return null;
  return (
    <button type="button" className="composer-btn clip" aria-label="Attach files" title="Attach CSV, Excel, JSON, text, Markdown or PDF (up to 10 MB each), or a PNG, JPEG, WebP or GIF image (up to 5 MB). You can also drop or paste files here." onClick={onAddFile} disabled={disabled}>
      <PaperclipIcon size={18} />
    </button>
  );
}

const pct = (m: ModelState) => (m.total ? Math.min(99, Math.floor((m.loaded / m.total) * 100)) : 0);
const mm = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function VoiceStatus({ state, model, onDismiss }: { state: VoiceState; model: ModelState; onDismiss: () => void }) {
  let text: string | null = null;
  if (state.phase === "error") text = state.message;
  else if (state.phase === "recording") {
    text = `Listening ${mm(state.seconds)}. Tap stop when you're done.`;
    if (model.status === "loading") text += ` Getting voice ready (${pct(model)}%, one-time ~${VOICE_DOWNLOAD_MB.wasm} MB download)…`;
  } else if (state.phase === "transcribing") {
    text = model.status === "loading" ? `Getting voice ready (${pct(model)}%)…` : "Turning speech into text…";
  }
  if (!text) return null;
  return (
    <div className="voice-status" data-state={state.phase} role="status" aria-live="polite">
      {state.phase === "recording" ? <span className="rec-dot" aria-hidden="true" /> : null}
      <span>{text}</span>
      {state.phase === "error" ? <button type="button" className="ghost voice-dismiss" onClick={onDismiss}>Dismiss</button> : null}
    </div>
  );
}

export function Composer(props: InputProps) {
  const { value, onChange } = props;
  const [supported, setSupported] = useState(false);
  useEffect(() => setSupported(voiceSupported()), []);
  const insert = useCallback((text: string) => onChange?.(appendDictation(value ?? "", text)), [onChange, value]);
  const voice = useVoice(insert);

  return (
    <VoiceCtx.Provider value={{ state: voice.state, model: voice.model }}>
      <div className="composer">
        <VoiceStatus state={voice.state} model={voice.model} onDismiss={voice.dismiss} />
        <CopilotChatInput
          {...props}
          addMenuButton={PaperclipButton}
          {...(supported ? { onStartTranscribe: voice.toggle, startTranscribeButton: MicButton } : {})}
        />
      </div>
    </VoiceCtx.Provider>
  );
}
