"use client";

// Replacements for CopilotKit's typing cursor and reasoning ("thinking") block, so the agent's
// work reads as one quiet list of steps: think → run code → think → answer.
import type { HTMLAttributes } from "react";
import { Sparkle } from "./Icons";

/** Shown while the agent is working and nothing else on screen says so. */
export function TypingIndicator({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...props} data-testid="copilot-loading-cursor" className={`typing ${className ?? ""}`} role="status" aria-label="Assistant is working">
      <span /><span /><span />
    </div>
  );
}

const secs = (s: number) => (s < 1 ? "a moment" : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

type HeaderProps = HTMLAttributes<HTMLButtonElement> & {
  isOpen?: boolean; label?: string; hasContent?: boolean; isStreaming?: boolean; elapsedSeconds?: number;
};

export function ThinkingHeader({ isOpen, hasContent, isStreaming, elapsedSeconds = 0, label: _label, className: _className, children: _children, ...props }: HeaderProps) {
  return (
    <button
      {...props}
      type="button"
      className="think-head"
      data-streaming={isStreaming || undefined}
      aria-expanded={hasContent ? isOpen : undefined}
      disabled={!hasContent}
    >
      <Sparkle className="think-icon" size={15} />
      <span className="think-label">{isStreaming ? "Thinking" : `Thought for ${secs(elapsedSeconds)}`}</span>
      {hasContent && (
        <svg className="think-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}
