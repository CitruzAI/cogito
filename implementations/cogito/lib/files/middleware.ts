// AG-UI middleware: turns attachment parts in user messages into plain-text notes before the agent sees them.
// Data files are read with code, never sent to the model, and Mastra memory stores what it gets, so the note is both
// what the model reads and what a reloaded chat shows (the UI turns note lines back into file chips).
// Images also keep an image part, but with a reference (`cogito-file:<id>`) in place of the bytes: the main model's
// wrapper swaps in the bytes right before the call (lib/files/images.ts), so memory stays small.
import { Observable, type Subscription } from "rxjs";
import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import type { FileMeta } from "./store";
import { imageRef, withImageScope } from "./images";

type Store = { bindToThread(owner: string, id: string, threadId: string): FileMeta | null };
type Part = { type?: string; text?: string; source?: { type?: string; value?: string; mimeType?: string }; metadata?: Record<string, unknown> };

/** The download URL the client puts in an attachment part. */
export const fileUrl = (id: string) => `/api/files/${id}`;
const URL_ID = /^\/api\/files\/(f_[a-z0-9]{20})$/;

/** One line per file. Kept stable: the UI parses it (app/components/attachments.ts) and history replays it. */
export const attachmentNote = (f: Pick<FileMeta, "name" | "summary" | "id">) => `[Attached file: ${f.name} · ${f.summary} · id ${f.id}]`;
export const unavailableNote = (name: string) => `[Attachment unavailable: ${name}]`;

function idOf(p: Part): string | null {
  const meta = p.metadata?.cogitoFileId;
  if (typeof meta === "string" && /^f_[a-z0-9]{20}$/.test(meta)) return meta;
  const url = p.source?.type === "url" ? p.source.value : undefined;
  return url ? URL_ID.exec(url)?.[1] ?? null : null;
}

/** The image part the model gets: a reference to this chat's file, resolved to its bytes at call time. */
export const imagePart = (f: Pick<FileMeta, "id" | "name" | "mime">) => ({
  type: "image" as const,
  source: { type: "url" as const, value: imageRef(f.id), mimeType: f.mime },
  metadata: { filename: f.name },
});

/**
 * Rewrite one user message's content. Text parts are kept in order; every attachment becomes a note line.
 * Without images the result is a string (as before); with images, one text part followed by the image parts.
 */
export function rewriteContent(content: unknown, owner: string, threadId: string, store: Store): unknown {
  if (!Array.isArray(content)) return content;
  const texts: string[] = [];
  const notes: string[] = [];
  const images: ReturnType<typeof imagePart>[] = [];
  for (const part of content as Part[]) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text") { if (part.text) texts.push(part.text); continue; }
    const filename = typeof part.metadata?.filename === "string" ? part.metadata.filename : "file";
    // Only files uploaded by this login are honoured: a client-made image part (inline data, another URL) is dropped.
    const id = idOf(part);
    const file = id ? store.bindToThread(owner, id, threadId) : null;
    notes.push(file ? attachmentNote(file) : unavailableNote(filename));
    if (file?.kind === "image") images.push(imagePart(file));
  }
  const text = [texts.join("\n").trim(), notes.join("\n")].filter(Boolean).join("\n\n");
  return images.length ? [{ type: "text", text }, ...images] : text;
}

export function rewriteInput(input: RunAgentInput, owner: string, store: Store): RunAgentInput {
  let changed = false;
  const messages = input.messages.map((m) => {
    if (m.role !== "user" || !Array.isArray(m.content)) return m;
    changed = true;
    return { ...m, content: rewriteContent(m.content, owner, input.threadId, store) } as typeof m;
  });
  return changed ? { ...input, messages } : input;
}

/** Rewrites attachments, and runs the agent in this login's and chat's scope so image references can be resolved. */
export function attachmentsMiddleware(owner: string, store: () => Store) {
  return (input: RunAgentInput, next: AbstractAgent) => {
    const rewritten = rewriteInput(input, owner, store());
    return new Observable<BaseEvent>((sub) => {
      let inner: Subscription | undefined;
      withImageScope({ owner, threadId: input.threadId }, () => { inner = next.run(rewritten).subscribe(sub); });
      return () => inner?.unsubscribe();
    });
  };
}
