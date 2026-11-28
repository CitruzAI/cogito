// Image attachments: checked and measured at upload, sent to the main model as image input through a reference that is
// resolved at call time, routed away from text-only fallbacks, and shown as thumbnails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Agent } from "@mastra/core/agent";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";
import { MockLanguageModelV3 } from "ai/test";
import { FileError, parseFile, summarize } from "../lib/files/parse";
import { IMAGE_REJECTED, IMAGE_TOO_LARGE, MAX_IMAGE_BYTES, isSupportedImage, ACCEPT } from "../lib/files/limits";
import { FileStore } from "../lib/files/store";
import { LocalBlobStore } from "../lib/files/blobs";
import { FilesBinding } from "../lib/files/binding";
import { attachmentNote, rewriteContent } from "../lib/files/middleware";
import {
  countImageRefs, imageRef, imageRouting, missingImageNote, notReadableNote, olderImageNote, resolveImages, textOnlyModelsFromEnv,
  withImageScope, withImages, type Resolve,
} from "../lib/files/images";
import { splitAttachments, fileBadge } from "../app/components/attachments";
import { metered, withCollector, type CallCost } from "../lib/metrics/turn";

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
/** A real 1×1 PNG. */
const PNG_1X1 = b64("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));
const u16be = (n: number) => [n >> 8, n & 255];
const u16le = (n: number) => [n & 255, n >> 8];
const u24le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const u32be = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];

const png = (w: number, h: number) => bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], u32be(13), "IHDR", u32be(w), u32be(h), [8, 6, 0, 0, 0], [0, 0, 0, 0]);
const jpeg = (w: number, h: number) => bytes([0xff, 0xd8], [0xff, 0xe0], u16be(16), "JFIF\0", new Array(9).fill(0), [0xff, 0xc0], u16be(17), [8], u16be(h), u16be(w), new Array(12).fill(0));
const gif = (w: number, h: number) => bytes("GIF89a", u16le(w), u16le(h), new Array(8).fill(0));
const webpX = (w: number, h: number) => bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8X", [10, 0, 0, 0], [0, 0, 0, 0], u24le(w - 1), u24le(h - 1), [0, 0]);
const webpL = (w: number, h: number) => { const v = (w - 1) | ((h - 1) << 14); return bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8L", [5, 0, 0, 0], [0x2f], [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255], [0, 0, 0]); };
const webp = (w: number, h: number) => bytes("RIFF", [0, 0, 0, 0], "WEBP", "VP8 ", [10, 0, 0, 0], [0, 0, 0], [0x9d, 0x01, 0x2a], u16le(w), u16le(h), [0, 0]);

function newStore() {
  const dir = mkdtempSync(join(tmpdir(), "cogito-images-"));
  return new FileStore(new Database(":memory:"), new LocalBlobStore(join(dir, "uploads")));
}

// ---------- upload ----------

test("images: real PNG, JPEG, GIF and WebP bytes are accepted and measured", async () => {
  const cases: [string, Uint8Array, string, string][] = [
    ["chart.png", png(1280, 720), "image/png", "image, PNG, 1280×720"],
    ["receipt.jpg", jpeg(640, 480), "image/jpeg", "image, JPEG, 640×480"],
    ["anim.gif", gif(320, 200), "image/gif", "image, GIF, 320×200"],
    ["x.webp", webpX(1920, 1080), "image/webp", "image, WebP, 1920×1080"],
    ["l.webp", webpL(300, 150), "image/webp", "image, WebP, 300×150"],
    ["v.webp", webp(64, 48), "image/webp", "image, WebP, 64×48"],
  ];
  for (const [name, b, mime, summary] of cases) {
    const p = await parseFile(name, "", b);
    assert.equal(p.kind, "image", name);
    assert.equal(p.image!.mime, mime, name);
    assert.equal(summarize(p), summary, name);
  }
  assert.equal(summarize(await parseFile("tiny.png", "image/png", PNG_1X1)), "image, PNG, 1×1");
});

test("images: the bytes decide, not the name; other formats and big images are refused", async () => {
  // A PNG the browser called a JPEG is stored as a PNG.
  assert.equal((await parseFile("shot.jpg", "image/jpeg", PNG_1X1)).image!.mime, "image/png");
  const heic = bytes([0, 0, 0, 0x18], "ftypheic", new Array(12).fill(0));
  for (const [name, mime, b] of [["photo.jpg", "image/jpeg", heic], ["photo.heic", "image/heic", heic], ["logo.svg", "image/svg+xml", bytes("<svg/>")], ["scan.tiff", "", bytes("II*\0")], ["fake.png", "image/png", bytes("hello")]] as const) {
    await assert.rejects(parseFile(name, mime, b), (e: unknown) => e instanceof FileError && e.message === IMAGE_REJECTED && e.status === 415, name);
  }
  const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
  big.set(png(10, 10));
  await assert.rejects(parseFile("big.png", "image/png", big), (e: unknown) => e instanceof FileError && e.message === IMAGE_TOO_LARGE && e.status === 413);
  assert.ok(isSupportedImage("a.JPEG", "") && isSupportedImage("x", "image/webp") && !isSupportedImage("a.heic", "image/heic"));
  for (const t of [".png", ".jpg", ".jpeg", ".webp", ".gif", "image/png", "image/jpeg", "image/webp", "image/gif"]) assert.ok(ACCEPT.split(",").includes(t), t);
  assert.equal(fileBadge("a.jpeg"), "JPG");
});

test("images: stored under their real type, listed by files.list(), not readable with code", async () => {
  const store = newStore();
  const f = await store.add({ owner: "me", name: "chart.png", mime: "", bytes: png(800, 600) });
  assert.equal(f.kind, "image");
  assert.equal(f.mime, "image/png");
  assert.deepEqual([f.width, f.height], [800, 600]);
  store.bindToThread("me", f.id, "t1");
  const files = new FilesBinding(store, { owner: "me", threadId: "t1" });
  assert.deepEqual(files.list().map((x) => [x.name, x.kind, x.width, x.height]), [["chart.png", "image", 800, 600]]);
  assert.throws(() => files.text("chart.png"), /is an image/);
  assert.throws(() => files.rows("chart.png"), /is an image/);
  assert.throws(() => files.json("chart.png"), /is an image/);
  // Bytes for the model: only in the chat the image belongs to, only for its owner.
  assert.ok(await store.rawInThread("me", "t1", f.id));
  assert.equal(await store.rawInThread("me", "t2", f.id), null);
  assert.equal(await store.rawInThread("them", "t1", f.id), null);
});

// ---------- message rewriting ----------

test("middleware: an image keeps its note line plus an image part that references the file", async () => {
  const store = newStore();
  const img = await store.add({ owner: "me", name: "chart.png", mime: "image/png", bytes: png(1280, 720) });
  const csv = await store.add({ owner: "me", name: "sales.csv", mime: "text/csv", bytes: new TextEncoder().encode("a\n1\n") });
  const theirs = await store.add({ owner: "them", name: "secret.png", mime: "image/png", bytes: PNG_1X1 });
  const content = [
    { type: "text", text: "What does this chart show?" },
    { type: "image", source: { type: "url", value: `/api/files/${img.id}`, mimeType: "image/png" }, metadata: { filename: "chart.png", cogitoFileId: img.id, summary: img.summary } },
    { type: "document", source: { type: "url", value: `/api/files/${csv.id}` }, metadata: { filename: "sales.csv", cogitoFileId: csv.id } },
    { type: "image", source: { type: "url", value: `/api/files/${theirs.id}` }, metadata: { filename: "secret.png", cogitoFileId: theirs.id } },
  ];
  const out = rewriteContent(content, "me", "t1", store) as unknown[];
  const bound = store.get("me", img.id)!;
  assert.deepEqual(out, [
    { type: "text", text: `What does this chart show?\n\n${attachmentNote(bound)}\n${attachmentNote(store.get("me", csv.id)!)}\n[Attachment unavailable: secret.png]` },
    { type: "image", source: { type: "url", value: `cogito-file:${img.id}`, mimeType: "image/png" }, metadata: { filename: "chart.png" } },
  ]);
  assert.match(attachmentNote(bound), /^\[Attached file: chart\.png · image, PNG, 1280×720 · id f_/);
  assert.deepEqual(rewriteContent(content, "me", "t1", store), out, "same result every time");

  // Live message and rewritten (stored) message both give one thumbnail chip per image.
  const live = splitAttachments(content).chips;
  assert.deepEqual(live.map((c) => [c.name, !!c.image]), [["chart.png", true], ["sales.csv", false], ["secret.png", true]]);
  const stored = splitAttachments(out);
  assert.equal(stored.text, "What does this chart show?");
  assert.deepEqual(stored.chips.map((c) => [c.name, c.id ?? null, !!c.image, !!c.unavailable]), [["chart.png", img.id, true, false], ["sales.csv", csv.id, false, false], ["secret.png", null, false, true]]);
});

// ---------- the model wrapper ----------

type Captured = { prompt: any; providerOptions?: any };
const ok = { stream: new ReadableStream() };
function fakeModel(fail = 0) {
  const calls: Captured[] = [];
  let failures = fail;
  const model = {
    modelId: "thinkingmachines/inkling-2-mini",
    supportedUrls: { "image/*": [/^data:image\//] },
    async doStream(o: Captured) { calls.push(o); if (failures-- > 0) throw new Error("provider_unavailable"); return ok; },
    async doGenerate(o: Captured) { calls.push(o); return { content: [] }; },
  };
  return { model, calls };
}

const userMsg = (...parts: any[]) => ({ role: "user", content: parts });
const imgPart = (id: string, name = "chart.png") => ({ type: "file", mediaType: "image/png", filename: name, data: imageRef(id) });
const ID = (n: number) => `f_${String(n).padStart(20, "0")}`;
const resolveAll: Resolve = async (_s, id) => ({ bytes: new TextEncoder().encode(id), mime: "image/png" });
const scope = { owner: "me", threadId: "t1" };
const chain = ["thinkingmachines/inkling-2-mini", "z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash"];

test("resolveImages: references become bytes; older, missing and text-only ones become notes", async () => {
  const prompt = [userMsg({ type: "text", text: "a" }, imgPart(ID(1), "old.png")), userMsg({ type: "text", text: "b" }, imgPart(ID(2), "new.png"), imgPart(ID(3), "gone.png"))];
  assert.equal(countImageRefs(prompt), 3);
  const resolve: Resolve = async (s, id) => (id === ID(3) ? null : resolveAll(s, id));
  const out = await resolveImages(prompt, { resolve, scope, max: 2 }) as any[];
  assert.deepEqual(out[0].content[1], { type: "text", text: olderImageNote("old.png") }, "the oldest image is past the budget");
  assert.deepEqual(new TextDecoder().decode(out[1].content[1].data), ID(2));
  assert.deepEqual(out[1].content[2], { type: "text", text: missingImageNote("gone.png") });
  assert.equal(countImageRefs(out), 0);
  const text = await resolveImages(prompt, { resolve, scope, textOnly: true }) as any[];
  assert.deepEqual(text[1].content[1], { type: "text", text: notReadableNote("new.png") });
  const noScope = await resolveImages(prompt, { resolve }) as any[];
  assert.deepEqual(noScope[1].content[1], { type: "text", text: missingImageNote("new.png") }, "outside a run nothing is resolved");
  assert.equal(prompt[1].content[1].data, imageRef(ID(2)), "the input prompt is not mutated");
});

test("routing: text-only fallbacks are split off (env-configurable)", () => {
  assert.deepEqual(imageRouting(chain), { imageModels: ["thinkingmachines/inkling-2-mini"], textModels: ["z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash"] });
  assert.deepEqual(imageRouting(["z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash"]).imageModels, [], "GLM as the main model: images go straight to the note path");
  assert.deepEqual(textOnlyModelsFromEnv({ LLM_TEXT_ONLY_MODELS: "a/b, c/d" }), ["a/b", "c/d"]);
  assert.deepEqual(textOnlyModelsFromEnv({ LLM_TEXT_ONLY_MODELS: "" }), []);
});

test("withImages: a turn without images is untouched; with images it goes to image models only", async () => {
  const { model, calls } = fakeModel();
  const m = withImages(model, { resolve: resolveAll, routing: imageRouting(chain), scope: () => scope });
  const plain = { prompt: [userMsg({ type: "text", text: "hi" })] };
  await m.doStream(plain as any);
  assert.equal(calls[0], plain, "same options object: default model chain");
  await m.doStream({ prompt: [userMsg({ type: "text", text: "what is this" }, imgPart(ID(1)))], providerOptions: { openrouter: { foo: 1 } } } as any);
  assert.deepEqual(calls[1].providerOptions, { openrouter: { foo: 1, model: "thinkingmachines/inkling-2-mini", models: ["thinkingmachines/inkling-2-mini"] } });
  assert.ok(calls[1].prompt[0].content[1].data instanceof Uint8Array);
  assert.ok((m.supportedUrls as any)["image/*"].some((r: RegExp) => r.test(imageRef(ID(1)))), "references aren't downloaded by the AI SDK");
  assert.ok((m.supportedUrls as any)["image/*"].some((r: RegExp) => r.test("data:image/png;base64,x")), "the provider's own patterns are kept");
});

test("withImages: if the image model fails, the turn is retried on text-only models with a note", async () => {
  const { model, calls } = fakeModel(1);
  const logs: string[] = [];
  const m = withImages(model, { resolve: resolveAll, routing: imageRouting(chain), scope: () => scope, log: (s) => logs.push(s) });
  const res = await m.doStream({ prompt: [userMsg({ type: "text", text: "what is this" }, imgPart(ID(1)))] } as any);
  assert.equal(res, ok);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].providerOptions.openrouter.models, ["z-ai/glm-5.3", "deepseek/deepseek-v4.1-flash"]);
  assert.equal(calls[1].providerOptions.openrouter.model, "z-ai/glm-5.3");
  assert.deepEqual(calls[1].prompt[0].content[1], { type: "text", text: notReadableNote("chart.png") });
  assert.match(logs[0], /retrying on z-ai\/glm-5.3/);

  // Cancelled by the user: no retry.
  const ac = new AbortController(); ac.abort();
  const f2 = fakeModel(1);
  await assert.rejects(withImages(f2.model, { resolve: resolveAll, routing: imageRouting(chain), scope: () => scope }).doStream({ prompt: [userMsg(imgPart(ID(1)))], abortSignal: ac.signal } as any), /provider_unavailable/);
  assert.equal(f2.calls.length, 1);
  // No text-only fallback configured: the error stands.
  const f3 = fakeModel(1);
  await assert.rejects(withImages(f3.model, { resolve: resolveAll, routing: imageRouting(["thinkingmachines/inkling-2-mini"]), scope: () => scope }).doStream({ prompt: [userMsg(imgPart(ID(1)))] } as any));
  // Text-only main model: straight to the note, one call.
  const f4 = fakeModel();
  await withImages(f4.model, { resolve: resolveAll, routing: imageRouting(["z-ai/glm-5.3"]), scope: () => scope }).doStream({ prompt: [userMsg(imgPart(ID(1)))] } as any);
  assert.equal(f4.calls.length, 1);
  assert.deepEqual(f4.calls[0].prompt[0].content[0], { type: "text", text: notReadableNote("chart.png") });
});

test("withImages: other providers (no routing) just get the bytes", async () => {
  const { model, calls } = fakeModel();
  await withImages(model, { resolve: resolveAll, scope: () => scope }).doGenerate({ prompt: [userMsg(imgPart(ID(1)))] } as any);
  assert.equal(calls[0].providerOptions, undefined);
  assert.ok(calls[0].prompt[0].content[0].data instanceof Uint8Array);
});

// ---------- end to end through a Mastra agent with memory ----------

test("Mastra: the reference reaches the model as bytes, memory keeps only the reference, cost is still metered", async () => {
  const store = newStore();
  const f = await store.add({ owner: "me", name: "chart.png", mime: "image/png", bytes: PNG_1X1 });
  store.bindToThread("me", f.id, "t1");
  const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } };
  const seen: any[] = [];
  const mock = new MockLanguageModelV3({
    doStream: async (o: any) => {
      seen.push(o.prompt);
      const parts = [{ type: "text-start", id: "x" }, { type: "text-delta", id: "x", delta: "A tiny image." }, { type: "text-end", id: "x" },
        { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage, providerMetadata: { openrouter: { usage: { cost: 0.0001 } } } }];
      return { stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }) } as never;
    },
  });
  const resolve: Resolve = async (s, id) => { const r = await store.rawInThread(s.owner, s.threadId, id); return r ? { bytes: r.bytes, mime: r.meta.mime } : null; };
  const model = withImages(metered(mock), { resolve });
  const storage = new LibSQLStore({ id: "img-test", url: "file::memory:" });
  const memory = new Memory({ storage, options: { lastMessages: 10, semanticRecall: false, workingMemory: { enabled: false } } });
  const agent = new Agent({ id: "a", name: "a", instructions: "x", model: model as never, memory });
  const calls: CallCost[] = [];
  await withCollector({ calls }, () => withImageScope({ owner: "me", threadId: "t1" }, async () => {
    // What @ag-ui/mastra makes of the middleware's image part (a named image with a type travels as a file part).
    const r = await agent.stream([{ role: "user", content: [{ type: "text", text: "what is this?" }, { type: "file", data: imageRef(f.id), mimeType: "image/png", filename: "chart.png" }] }] as never,
      { memory: { thread: "t1", resource: "me" } });
    for await (const _ of r.fullStream) { /* drain */ }
  }));
  const user = seen[0].find((m: any) => m.role === "user");
  const file = user.content.find((p: any) => p.type === "file");
  assert.ok(file, "the model got the image");
  assert.deepEqual([...file.data], [...PNG_1X1], "as the stored bytes");
  assert.equal(file.mediaType, "image/png");
  const { messages } = await memory.recall({ threadId: "t1", resourceId: "me" } as never) as { messages: any[] };
  const storedPart = messages.find((m) => m.role === "user").content.parts.find((p: any) => p.type === "file");
  assert.equal(storedPart.data, imageRef(f.id), "memory stores the reference, not the bytes");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].costUsd, 0.0001);
});

// ---------- serving ----------

test("GET /api/files/[id]: images inline with their real type; other files stay downloads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cogito-images-route-"));
  const secret = "s".repeat(40);
  Object.assign(process.env, { APP_PASSWORD: "pw", SESSION_SECRET: secret, APP_DB_PATH: join(dir, "app.db"), FILES_DIR: join(dir, "uploads") });
  for (const k of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]) delete process.env[k];
  const { createSessionToken, sessionUser, SESSION_COOKIE } = await import("../lib/auth");
  const { fileStore } = await import("../lib/files/store");
  const { GET } = await import("../app/api/files/[id]/route");
  const cookie = `${SESSION_COOKIE}=${createSessionToken(secret)}`;
  const owner = sessionUser(new Request("http://x/", { headers: { cookie } }))!.id;
  const img = await fileStore().add({ owner, name: "chart.png", mime: "image/png", bytes: PNG_1X1 });
  const csv = await fileStore().add({ owner, name: "a.csv", mime: "text/csv", bytes: new TextEncoder().encode("a\n1\n") });
  const get = (id: string, c = cookie) => GET(new Request(`http://x/api/files/${id}`, { headers: { cookie: c } }), { params: Promise.resolve({ id }) });

  const r = await get(img.id);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png");
  assert.match(r.headers.get("content-disposition") ?? "", /^inline; filename="chart.png"/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), PNG_1X1);

  const d = await get(csv.id);
  assert.equal(d.headers.get("content-type"), "application/octet-stream");
  assert.match(d.headers.get("content-disposition") ?? "", /^attachment/);
  assert.equal((await get(img.id, `${SESSION_COOKIE}=${createSessionToken(secret)}`)).status, 404, "another login can't see it");
  assert.equal((await get(img.id, "")).status, 401);
});

// ---------- the real OpenRouter provider (spec v4 wraps file data as { type: "url", url }) ----------

test("withImages: spec v4 file data ({ type: 'url', url }) is resolved to { type: 'data', data }", async () => {
  const { model, calls } = fakeModel();
  const v4 = { type: "file", mediaType: "image/png", filename: "chart.png", data: { type: "url", url: new URL(imageRef(ID(1))) } };
  await withImages(model, { resolve: resolveAll, routing: imageRouting(chain), scope: () => scope }).doStream({ prompt: [userMsg({ type: "text", text: "hi" }, v4)] } as any);
  const data = calls[0].prompt[0].content[1].data;
  assert.equal(data.type, "data");
  assert.ok(data.data instanceof Uint8Array);
  // A malformed reference never reaches the provider either.
  const bad = { ...v4, data: { type: "url", url: new URL("cogito-file:nope") } };
  const f2 = fakeModel();
  await withImages(f2.model, { resolve: resolveAll, scope: () => scope }).doStream({ prompt: [userMsg(bad)] } as any);
  assert.deepEqual(f2.calls[0].prompt[0].content[0], { type: "text", text: missingImageNote("chart.png") });
});

async function openRouterAgentRun(store: FileStore, fileId: string, threadId: string) {
  const { createOpenRouter } = await import("@openrouter/ai-sdk-provider");
  const bodies: any[] = [];
  const sse = [
    { id: "g", model: "thinkingmachines/inkling-2-mini", choices: [{ index: 0, delta: { role: "assistant", content: "A tiny image." }, finish_reason: null }] },
    { id: "g", model: "thinkingmachines/inkling-2-mini", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8, cost: 0.0002 } },
  ].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  const id = "thinkingmachines/inkling-2-mini";
  const base = createOpenRouter({ apiKey: "sk-or-test", fetch: fakeFetch })(id, { usage: { include: true }, models: chain });
  const resolve: Resolve = async (s, fid) => { const r = await store.rawInThread(s.owner, s.threadId, fid); return r ? { bytes: r.bytes, mime: r.meta.mime } : null; };
  const model = withImages(metered(base), { resolve, routing: imageRouting(chain) });
  const storage = new LibSQLStore({ id: `or-${threadId}`, url: "file::memory:" });
  const memory = new Memory({ storage, options: { lastMessages: 10, semanticRecall: false, workingMemory: { enabled: false } } });
  const agent = new Agent({ id: "a", name: "a", instructions: "x", model: model as never, memory });
  const calls: CallCost[] = [];
  let error: unknown;
  await withCollector({ calls }, () => withImageScope({ owner: "me", threadId }, async () => {
    for (const text of ["what is this?", "and the colours?"]) {
      const content = text === "what is this?" ? [{ type: "text", text }, { type: "file", data: imageRef(fileId), mimeType: "image/png", filename: "chart.png" }] : text;
      const r = await agent.stream([{ role: "user", content }] as never, { memory: { thread: threadId, resource: "me" } });
      for await (const ch of r.fullStream as AsyncIterable<any>) if (ch.type === "error") error = ch.payload?.error ?? ch;
    }
  }));
  return { bodies, calls, error };
}

test("OpenRouter end to end: the image goes out as a data URL on this turn and the next, never as cogito-file", async () => {
  const store = newStore();
  const f = await store.add({ owner: "me", name: "chart.png", mime: "image/png", bytes: PNG_1X1 });
  store.bindToThread("me", f.id, "t-or");
  const { bodies, calls, error } = await openRouterAgentRun(store, f.id, "t-or");
  assert.equal(error, undefined, String(error));
  assert.equal(bodies.length, 2, "two turns, one call each");
  for (const b of bodies) {
    const raw = JSON.stringify(b);
    assert.ok(!raw.includes("cogito-file"), "no raw reference reaches OpenRouter");
    assert.ok(raw.includes(`data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`), "the image is sent as a data URL");
    assert.deepEqual(b.models, ["thinkingmachines/inkling-2-mini"], "image turns skip the text-only fallbacks");
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0].costUsd, 0.0002, "the cost label still gets OpenRouter's cost");
});

test("OpenRouter end to end: a missing file becomes a note and the chat still answers", async () => {
  const store = newStore();
  const { bodies, error } = await openRouterAgentRun(store, ID(9), "t-missing");
  assert.equal(error, undefined, String(error));
  const raw = JSON.stringify(bodies[0]);
  assert.ok(!raw.includes("cogito-file:f_"), "no raw reference");
  assert.ok(raw.includes("[Image unavailable: chart.png]"));
});
