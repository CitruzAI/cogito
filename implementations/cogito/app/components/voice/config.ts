// Voice input: Moonshine speech-to-text running in the browser with Transformers.js. Audio never leaves the device.
// To switch to the larger, more accurate model, change VOICE_MODEL to "onnx-community/moonshine-base-ONNX"
// (or set NEXT_PUBLIC_VOICE_MODEL). Both are English only.

export const VOICE_MODEL = process.env.NEXT_PUBLIC_VOICE_MODEL || "onnx-community/moonshine-tiny-ONNX";

/**
 * Where model files come from. Default: the Hugging Face Hub. Set NEXT_PUBLIC_VOICE_MODEL_HOST to a mirror that
 * keeps the Hub's layout (<host>/<model>/resolve/main/onnx/...), e.g. a public R2 bucket; it is added to the CSP.
 */
export const VOICE_MODEL_HOST = process.env.NEXT_PUBLIC_VOICE_MODEL_HOST || "https://huggingface.co/";

/** Per-device weights, as in the Transformers.js Moonshine demo: the encoder stays fp32 (quantizing it hurts accuracy). */
export const VOICE_DTYPES = {
  webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" },
  wasm: { encoder_model: "fp32", decoder_model_merged: "q8" },
} as const;

/** One-time download for moonshine-tiny, from the Hub's file sizes: 30.9 MB encoder + 44.7 / 20.2 MB decoder. */
export const VOICE_DOWNLOAD_MB = { webgpu: 76, wasm: 51 } as const;

export const MAX_RECORDING_SECONDS = 30;
export const SAMPLE_RATE = 16_000;
