// LLM provider selection from env. Keys are read from env by the providers; never logged.
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { metered } from "./metrics/turn";
import { imageRouting, textOnlyModelsFromEnv, withImages, type Resolve } from "./files/images";
import { fileStore } from "./files/store";

/** Image references in the prompt become the file's bytes, only for this login's files in this chat. */
const resolveImage: Resolve = async ({ owner, threadId }, id) => {
  const found = await fileStore().rawInThread(owner, threadId, id);
  return found && found.meta.kind === "image" ? { bytes: found.bytes, mime: found.meta.mime } : null;
};

const DEFAULTS = {
  openrouter: "thinkingmachines/inkling-2-mini",
  anthropic: "claude-sonnet-4-6",
  openai: "gpt-5",
} as const;
type Provider = keyof typeof DEFAULTS;
const EFFORTS = ["xhigh", "high", "medium", "low", "minimal", "none"] as const;
type Effort = (typeof EFFORTS)[number];

/** LLM_MAX_OUTPUT_TOKENS caps each call's output. Unset, OpenRouter reserves the model's maximum, which a low balance can't cover. */
export function maxOutputTokensFromEnv(): { maxTokens?: number } {
  const n = Number(process.env.LLM_MAX_OUTPUT_TOKENS);
  return Number.isFinite(n) && n > 0 ? { maxTokens: Math.floor(n) } : {};
}

let logged = "";
function logModelOnce(provider: string, id: string) {
  const key = `${provider}/${id}`;
  if (logged === key) return;
  logged = key;
  console.log(`[model] main LLM: ${id} via ${provider}`);
}

export function getModel() {
  const provider = (process.env.LLM_PROVIDER || "openrouter") as Provider;
  if (!(provider in DEFAULTS)) throw new Error(`LLM_PROVIDER must be one of ${Object.keys(DEFAULTS).join(", ")}`);
  // LLM_MODEL switches the main model, e.g. LLM_MODEL=z-ai/glm-5.3 to go back to GLM 5.3.
  const id = process.env.LLM_MODEL || DEFAULTS[provider];
  logModelOnce(provider, id);
  switch (provider) {
    case "openrouter": {
      // The OpenRouter provider keeps reasoning details across tool-call turns
      // (some models, e.g. Gemini 3, need them replayed).
      const effort = (process.env.LLM_REASONING_EFFORT || "medium") as Effort;
      if (!EFFORTS.includes(effort)) throw new Error(`LLM_REASONING_EFFORT must be one of ${EFFORTS.join(", ")}`);
      // Fallback models are tried by OpenRouter if the primary errors (e.g. upstream "provider_unavailable").
      const fallbacks = (process.env.LLM_FALLBACK_MODELS ?? "z-ai/glm-5.3,deepseek/deepseek-v4.1-flash").split(",").map((m) => m.trim()).filter(Boolean);
      // usage.include: OpenRouter reports each call's cost (whichever model answered), shown next to Copy (lib/metrics/turn.ts).
      // OPENROUTER_BASE_URL points at a local stand-in (evals/mock-llm.mjs) for offline smoke tests; unset in production.
      const model = metered(createOpenRouter({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: process.env.OPENROUTER_BASE_URL || undefined })(id, {
        reasoning: { effort },
        usage: { include: true },
        ...maxOutputTokensFromEnv(),
        ...(fallbacks.length ? { models: [id, ...fallbacks] } : {}),
      }));
      // Turns with images skip the text-only fallbacks, and fall back to them without the images (lib/files/images.ts).
      return withImages(model, { resolve: resolveImage, routing: imageRouting([id, ...fallbacks], textOnlyModelsFromEnv()) });
    }
    case "anthropic":
      return withImages(metered(createAnthropic()(id)), { resolve: resolveImage }); // ANTHROPIC_API_KEY (no cost reported: shown as "~")
    case "openai":
      return withImages(metered(createOpenAI()(id)), { resolve: resolveImage }); // OPENAI_API_KEY (no cost reported: shown as "~")
  }
}
