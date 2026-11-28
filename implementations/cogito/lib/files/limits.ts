// Attachment limits and accepted types. Isomorphic: the chat input and the server both read these.

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Images go to the main model as image input; most providers cap one image at about 5 MB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES_PER_THREAD = 20;

/** Image formats the main model reads. Others (HEIC, SVG, BMP, TIFF, AVIF) are refused with IMAGE_REJECTED. */
export const IMAGE_TYPES = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" } as const;
export type ImageFormat = keyof typeof IMAGE_TYPES;

export const IMAGE_REJECTED =
  "That image format isn't supported. Attach a PNG, JPEG, WebP or GIF image (or take a screenshot of it).";
export const IMAGE_TOO_LARGE = `That image is over the ${MAX_IMAGE_BYTES / 1024 / 1024} MB limit. Try a smaller screenshot or a JPEG.`;

/** The `accept` filter for the file picker (extensions and MIME types). */
export const ACCEPT = [
  ".csv", ".tsv", ".xlsx", ".json", ".txt", ".md", ".markdown", ".pdf",
  ".png", ".jpg", ".jpeg", ".webp", ".gif",
  "text/csv", "text/tab-separated-values", "text/plain", "text/markdown", "application/json", "application/pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ...Object.values(IMAGE_TYPES),
].join(",");

export function isImage(name: string, mime: string) {
  return mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|svg|tiff?)$/i.test(name);
}

/** An image in one of the formats we accept, by its name or MIME type (the bytes are checked on the server). */
export function isSupportedImage(name: string, mime: string) {
  return (Object.values(IMAGE_TYPES) as string[]).includes(mime) || /\.(png|jpe?g|gif|webp)$/i.test(name);
}
