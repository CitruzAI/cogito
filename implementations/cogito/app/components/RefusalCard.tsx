"use client";

import { DENIED, IN_SCOPE_SHORT, SUGGESTIONS, type ParsedRefusal } from "@/lib/scope";
import { ArrowRight, HandIcon } from "./Icons";
import { useSendPrompt } from "./useSendPrompt";

/** Shown in place of an out-of-scope answer: a short, polite decline plus a few in-scope prompts. */
export function RefusalCard({ refusal }: { refusal: ParsedRefusal }) {
  const { send, running } = useSendPrompt();
  const d = DENIED[refusal.category];
  return (
    <aside className="refusal" data-category={refusal.category} aria-label="Outside what this assistant covers">
      <div className="refusal-head">
        <span className="refusal-icon" aria-hidden="true"><HandIcon size={16} strokeWidth={2} /></span>
        <div>
          <p className="refusal-title">That&rsquo;s outside what I can help with</p>
          <p className="refusal-kind">{d.label}</p>
        </div>
      </div>
      <p className="refusal-body">{d.decline} I&rsquo;m happy to help with {IN_SCOPE_SHORT}. You could try:</p>
      <ul className="refusal-suggestions">
        {SUGGESTIONS[refusal.category].map((s) => (
          <li key={s}>
            <button type="button" disabled={running} onClick={() => send(s)}>
              <span>{s}</span>
              <ArrowRight size={14} strokeWidth={2.1} />
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
