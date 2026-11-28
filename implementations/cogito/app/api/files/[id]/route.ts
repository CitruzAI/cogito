// Download an attachment you uploaded. Only the uploader's session can read it; nothing is public.
// Images (checked PNG, JPEG, WebP or GIF bytes) are served inline so the chat can show thumbnails; everything else
// is always a download.
import { NextResponse } from "next/server";
import { sessionUser } from "@/lib/auth";
import { fileStore, isFileId } from "@/lib/files/store";
import { IMAGE_TYPES } from "@/lib/files/limits";

const INLINE_TYPES = new Set<string>(Object.values(IMAGE_TYPES));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = sessionUser(request);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!isFileId(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const found = await fileStore().raw(user.id, id);
  if (!found) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (found.meta.kind === "image" && INLINE_TYPES.has(found.meta.mime)) {
    return new NextResponse(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "Content-Type": found.meta.mime,
        "Content-Disposition": contentDisposition(found.meta.name).replace(/^attachment/, "inline"),
        "Content-Length": String(found.bytes.length),
        // The file never changes; the session cookie still gates every request.
        "Cache-Control": "private, max-age=86400",
        // Only checked raster bytes get here, typed as what they are (the app-wide CSP applies too).
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return new NextResponse(new Uint8Array(found.bytes), {
    status: 200,
    headers: {
      // Always a download, never rendered inline, so an uploaded HTML/SVG-ish file can't run on our origin.
      "Content-Type": "application/octet-stream",
      "Content-Disposition": contentDisposition(found.meta.name),
      "Content-Length": String(found.bytes.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
