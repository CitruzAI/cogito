"use client";

import { DENIED, type ParsedRefusal } from "@/lib/scope";
import { HandIcon } from "./Icons";

/** Small inline note for the declined part of a mixed request; the rest of the request is answered below it. */
export function DeclineNote({ note }: { note: ParsedRefusal }) {
  return (
    <p className="decline-note" data-category={note.category} role="note">
      <HandIcon size={13} strokeWidth={2} aria-hidden="true" />
      <span>
        <strong>Skipped: {DENIED[note.category].label.toLowerCase()}.</strong> That part is outside what I can help with; here&rsquo;s the rest.
      </span>
    </p>
  );
}
