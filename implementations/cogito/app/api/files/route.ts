// Attachment upload: multipart form with `file`. Parsed and stored server-side,
// scoped to the caller's session identity; the message that sends it binds it to its chat. Returns what the chat input needs to show and send the file.
import { NextResponse } from "next/server";
import { sessionUser } from "@/lib/auth";
import { fileStore } from "@/lib/files/store";
import { fileUrl } from "@/lib/files/middleware";
import { FileError, MAX_FILE_BYTES } from "@/lib/files/parse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const user = sessionUser(request);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // Reject oversized bodies before reading them (multipart adds a little overhead to the file itself).
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_FILE_BYTES + 64 * 1024) return NextResponse.json({ error: `That file is over the ${MAX_FILE_BYTES / 1024 / 1024} MB limit.` }, { status: 413 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a file upload." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Expected a file upload." }, { status: 400 });

  try {
    const meta = await fileStore().add({
      owner: user.id, name: file.name, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return NextResponse.json({ id: meta.id, name: meta.name, mime: meta.mime, size: meta.size, kind: meta.kind, summary: meta.summary, url: fileUrl(meta.id) });
  } catch (e) {
    if (e instanceof FileError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[files] upload failed:", (e as Error).message);
    return NextResponse.json({ error: "Upload failed. Please try again." }, { status: 500 });
  }
}
