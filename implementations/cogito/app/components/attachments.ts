// Attachment chips for user messages. A live message carries attachment parts (with our metadata); a message
// reloaded from history carries the server's note lines instead (lib/files/middleware.ts). Both become chips.

export type Chip = { id?: string; name: string; summary?: string; unavailable?: boolean; /** Shown as a thumbnail. */ image?: boolean };

const NOTE = /^\[Attached file: (.+?) · (.+?) · id (f_[a-z0-9]{20})\]$/;
const UNAVAILABLE = /^\[Attachment unavailable: (.+)\]$/;
// Older chats (before images were supported) carry this line for an image that was never sent.
const IMAGE = /^\[Image not sent: (.+?)\. Images can't be read.*\]$/;
const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;
const isImageChip = (name: string, summary?: string, mime?: string) => (summary ? /^image\b/.test(summary) : false) || (mime ? mime.startsWith("image/") : false) || (!summary && IMAGE_NAME.test(name));

type Part = { type?: string; text?: string; metadata?: Record<string, unknown>; source?: { type?: string; value?: string; mimeType?: string } };

/** Splits a user message's content into the text to show and the file chips. */
export function splitAttachments(content: unknown): { text: string; chips: Chip[] } {
  const chips: Chip[] = [];
  let text: string;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const p of content as Part[]) {
      if (p?.type === "text") { if (p.text) texts.push(p.text); continue; }
      if (!p || typeof p !== "object") continue;
      // The server's image reference travels with its note line, which already makes the chip.
      if (typeof p.source?.value === "string" && p.source.value.startsWith("cogito-file:")) continue;
      const m = p.metadata ?? {};
      const id = typeof m.cogitoFileId === "string" ? m.cogitoFileId : undefined;
      const name = typeof m.filename === "string" ? m.filename : "file";
      const summary = typeof m.summary === "string" ? m.summary : undefined;
      chips.push({ id, name, summary, ...(p.type === "image" || isImageChip(name, summary, p.source?.mimeType) ? { image: true } : {}) });
    }
    text = texts.join("\n");
  } else {
    text = typeof content === "string" ? content : "";
  }
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    let m: RegExpExecArray | null;
    if ((m = NOTE.exec(t))) chips.push({ name: m[1], summary: m[2], id: m[3], ...(isImageChip(m[1], m[2]) ? { image: true } : {}) });
    else if ((m = UNAVAILABLE.exec(t))) chips.push({ name: m[1], unavailable: true });
    else if ((m = IMAGE.exec(t))) chips.push({ name: m[1], summary: "image, not sent", unavailable: true });
    else kept.push(line);
  }
  return { text: kept.join("\n").trim(), chips };
}

export function fileBadge(name: string): string {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return ({ csv: "CSV", tsv: "TSV", xlsx: "XLSX", json: "JSON", txt: "TXT", md: "MD", markdown: "MD", pdf: "PDF", png: "PNG", jpg: "JPG", jpeg: "JPG", webp: "WEBP", gif: "GIF" } as Record<string, string>)[ext] ?? "FILE";
}
