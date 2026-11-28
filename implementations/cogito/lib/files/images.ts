// Images in the chat go to the main model as image input, unlike other attachments (which code reads).
//
// Mastra memory stores a small reference, `cogito-file:<id>`, in place of the image (see lib/files/middleware.ts), so the
// database and a reloaded chat never carry the bytes. This wrapper around the main model swaps each reference for the
// file's bytes right before the call, scoped to the login and chat the run belongs to (an AsyncLocalStorage context set
// by the attachments middleware).
//
// Fallbacks: GLM 5.3 and DeepSeek V4.1 Flash read text only. On OpenRouter, a turn that carries images is sent to the
// image-capable models of the chain only (Inkling 2 Mini by default). If that call fails, the turn is retried on the
// text-only fallbacks with each image replaced by a note, so the answer says the image couldn't be read this time
// instead of the turn breaking.
import { AsyncLocalStorage } from "node:async_hooks";

export const IMAGE_REF = "cogito-file:";
export const imageRef = (id: string) => `${IMAGE_REF}${id}`;
const REF_ID = /^cogito-file:(f_[a-z0-9]{20})$/;

/** At most this many images go with one model call (the newest); older ones become a note. */
export const MAX_IMAGES_PER_CALL = 6;

/** Known text-only models; override with LLM_TEXT_ONLY_MODELS (comma-separated). */
export const DEFAULT_TEXT_ONLY_MODELS = ["z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash"];

export const notReadableNote = (name: string) =>
  `[Image not readable this time: ${name}. The image couldn't be sent to the model this turn. Tell the user plainly that you couldn't see the image this time and ask them to try again in a moment. Don't guess what it shows.]`;
export const olderImageNote = (name: string) => `[Earlier image not resent: ${name}. If you need it again, ask the user to attach it again.]`;
export const missingImageNote = (name: string) => `[Image unavailable: ${name}]`;

// ---------- which login and chat the current run belongs to ----------

export type ImageScope = { owner: string; threadId: string };
const als = new AsyncLocalStorage<ImageScope>();
export const withImageScope = <T>(scope: ImageScope, fn: () => T): T => als.run(scope, fn);
export const currentImageScope = () => als.getStore();

// ---------- prompt rewriting ----------

type Part = { type: string; text?: string; data?: unknown; mediaType?: string; filename?: string; [k: string]: unknown };
type Msg = { role: string; content: unknown; [k: string]: unknown };
export type Resolve = (scope: ImageScope, id: string) => Promise<{ bytes: Uint8Array; mime: string } | null>;

/**
 * The reference in a file part's data, whatever shape the AI SDK gave it: a string or URL (provider spec v2/v3), or
 * `{ type: "url", url }` (spec v4, what @openrouter/ai-sdk-provider receives today). Any `cogito-file:` value counts,
 * so a malformed one becomes a note instead of reaching the provider.
 */
function refText(data: unknown): string | null {
  if (typeof data === "string") return data.startsWith(IMAGE_REF) ? data : null;
  if (data instanceof URL) return data.href.startsWith(IMAGE_REF) ? data.href : null;
  if (data && typeof data === "object" && (data as { type?: unknown }).type === "url") return refText((data as { url?: unknown }).url);
  return null;
}
const refId = (data: unknown) => { const t = refText(data); return t ? REF_ID.exec(t)?.[1] ?? null : null; };

/** The bytes in the same shape the reference came in: `{ type: "data", data }` for spec v4, raw bytes otherwise. */
const bytesLike = (ref: unknown, bytes: Uint8Array) =>
  ref && typeof ref === "object" && !(ref instanceof URL) ? { type: "data", data: bytes } : bytes;

const isImageRef = (p: Part) => p?.type === "file" && refText(p.data) !== null;
const textPart = (text: string): Part => ({ type: "text", text });

/** How many image references a prompt carries. */
export function countImageRefs(prompt: unknown): number {
  if (!Array.isArray(prompt)) return 0;
  let n = 0;
  for (const m of prompt as Msg[]) if (Array.isArray(m.content)) n += (m.content as Part[]).filter(isImageRef).length;
  return n;
}

/**
 * Every image reference becomes the image's bytes (newest MAX_IMAGES_PER_CALL only), or a note when it is older,
 * can't be found in this chat, or `textOnly` is set (the model answering can't see images).
 */
export async function resolveImages(prompt: unknown, opts: { resolve: Resolve; scope?: ImageScope; textOnly?: boolean; max?: number }): Promise<unknown> {
  if (!Array.isArray(prompt)) return prompt;
  const max = opts.max ?? MAX_IMAGES_PER_CALL;
  // Newest first, so the budget goes to the latest images.
  const refs: { m: number; p: number }[] = [];
  (prompt as Msg[]).forEach((m, mi) => { if (Array.isArray(m.content)) (m.content as Part[]).forEach((p, pi) => { if (isImageRef(p)) refs.push({ m: mi, p: pi }); }); });
  if (!refs.length) return prompt;
  refs.reverse();
  const replaced = new Map<string, Part>();
  await Promise.all(refs.map(async ({ m, p }, i) => {
    const part = ((prompt as Msg[])[m].content as Part[])[p];
    const name = part.filename || "image";
    let out: Part;
    if (opts.textOnly) out = textPart(notReadableNote(name));
    else if (i >= max) out = textPart(olderImageNote(name));
    else {
      const id = refId(part.data);
      const found = opts.scope && id ? await opts.resolve(opts.scope, id).catch(() => null) : null;
      out = found ? { ...part, data: bytesLike(part.data, found.bytes), mediaType: found.mime } : textPart(missingImageNote(name));
    }
    replaced.set(`${m}:${p}`, out);
  }));
  return (prompt as Msg[]).map((msg, mi) => (Array.isArray(msg.content)
    ? { ...msg, content: (msg.content as Part[]).map((part, pi) => replaced.get(`${mi}:${pi}`) ?? part) }
    : msg));
}

// ---------- model routing ----------

/** OpenRouter model chains for a turn with images: image-capable models first, then the text-only ones. */
export type ImageRouting = { imageModels: string[]; textModels: string[] };

export function imageRouting(chain: string[], textOnly: string[] = DEFAULT_TEXT_ONLY_MODELS): ImageRouting {
  const isText = (m: string) => textOnly.includes(m);
  return { imageModels: chain.filter((m) => !isText(m)), textModels: chain.filter(isText) };
}

export function textOnlyModelsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  const raw = env.LLM_TEXT_ONLY_MODELS;
  return raw === undefined ? DEFAULT_TEXT_ONLY_MODELS : raw.split(",").map((m) => m.trim()).filter(Boolean);
}

type CallOpts = { prompt: unknown; providerOptions?: Record<string, Record<string, unknown> | undefined>; abortSignal?: AbortSignal; [k: string]: unknown };
type Model = {
  supportedUrls?: unknown;
  doStream(opts: CallOpts): Promise<unknown>;
  doGenerate(opts: CallOpts): Promise<unknown>;
};

/** OpenRouter's per-call override of the model and its fallback list (spread over the request body). */
function onModels(opts: CallOpts, models: string[]): CallOpts {
  return { ...opts, providerOptions: { ...opts.providerOptions, openrouter: { ...opts.providerOptions?.openrouter, model: models[0], models } } };
}

/** Lets image references through the AI SDK untouched (they are resolved here, not downloaded). */
function withRefUrls(supported: unknown): unknown {
  const add = (s: unknown) => {
    const rec = (s && typeof s === "object" ? s : {}) as Record<string, RegExp[]>;
    return { ...rec, "image/*": [...(rec["image/*"] ?? []), /^cogito-file:/] };
  };
  return supported && typeof (supported as PromiseLike<unknown>).then === "function" ? Promise.resolve(supported).then(add) : add(supported);
}

/**
 * Wraps the main model: resolves image references and, for OpenRouter (`routing` set), sends a turn with images to the
 * image-capable models only, retrying on the text-only ones with notes in place of the images if that fails.
 */
export function withImages<M extends object>(model: M, opts: { resolve: Resolve; routing?: ImageRouting; scope?: () => ImageScope | undefined; log?: (msg: string) => void }): M {
  const m = model as unknown as Model;
  const scopeOf = opts.scope ?? currentImageScope;
  const log = opts.log ?? ((msg: string) => console.warn(msg));

  const call = async (kind: "doStream" | "doGenerate", callOpts: CallOpts) => {
    const images = countImageRefs(callOpts.prompt);
    if (!images) return m[kind](callOpts);
    const scope = scopeOf();
    const resolved = (textOnly: boolean) => resolveImages(callOpts.prompt, { resolve: opts.resolve, scope, textOnly });
    const routing = opts.routing;
    if (!routing) return m[kind]({ ...callOpts, prompt: await resolved(false) });
    if (routing.imageModels.length) {
      try {
        return await m[kind](onModels({ ...callOpts, prompt: await resolved(false) }, routing.imageModels));
      } catch (e) {
        if (!routing.textModels.length || callOpts.abortSignal?.aborted) throw e;
        log(`[images] ${routing.imageModels.join(", ")} failed with ${images} image(s) (${(e as Error).message}); retrying on ${routing.textModels.join(", ")} without the images`);
      }
    }
    return m[kind](onModels({ ...callOpts, prompt: await resolved(true) }, routing.textModels));
  };

  return new Proxy(model, {
    get(target, prop) {
      if (prop === "doStream") return (o: CallOpts) => call("doStream", o);
      if (prop === "doGenerate") return (o: CallOpts) => call("doGenerate", o);
      if (prop === "supportedUrls") return withRefUrls(Reflect.get(target, prop, target));
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
