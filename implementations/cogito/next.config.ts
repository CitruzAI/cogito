import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";

/**
 * On-device voice input (app/components/voice) downloads the Moonshine model from the Hugging Face Hub, which
 * redirects to its CDN hosts, unless NEXT_PUBLIC_VOICE_MODEL_HOST points at a mirror. The ONNX Runtime WASM files
 * are served by this app from /ort (scripts/copy-ort.mjs).
 */
function modelHosts(): string {
  const custom = process.env.NEXT_PUBLIC_VOICE_MODEL_HOST;
  if (custom) {
    try { return new URL(custom).origin; } catch { /* fall back to the Hub */ }
  }
  return "https://huggingface.co https://*.huggingface.co https://*.hf.co";
}

/**
 * Content Security Policy. Everything the app loads is same-origin: Next's own chunks, next/font files (self-hosted),
 * the CopilotKit endpoint (/api/copilotkit), /api/validate, attachments (/api/files) and PDF downloads (/api/pdf/<id>).
 * The exceptions: img-src also allows DuckDuckGo's favicon service for the web-source icons, and connect-src allows
 * the voice model's host. 'wasm-unsafe-eval' lets the voice worker compile ONNX Runtime's WebAssembly (it does not
 * allow eval of JavaScript). Inline scripts and
 * styles stay allowed because Next's App Router injects inline bootstrap scripts and React/CopilotKit set inline
 * styles (a nonce-based CSP would force every page to render dynamically). Dev mode also needs eval and websockets
 * for HMR.
 */
export const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // Web-source favicons come from DuckDuckGo's icon service (app/components/RunCell.tsx).
  "img-src 'self' data: blob: https://icons.duckduckgo.com",
  "font-src 'self' data:",
  `connect-src 'self' ${modelHosts()}${dev ? " ws: wss:" : ""}`,
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "worker-src 'self' blob:",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

export const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Microphone for voice input, this origin only.
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=()" },
];

const config: NextConfig = {
  agentRules: false,
  poweredByHeader: false,
  // Attachments are up to 10 MB; the proxy (auth gate) buffers request bodies and would cut larger ones at its 10 MB default.
  experimental: { proxyClientMaxBodySize: "11mb" },
  // Native / WASM / heavy server deps stay as runtime node_modules instead of being bundled.
  serverExternalPackages: ["better-sqlite3", "quickjs-emscripten", "esbuild", "pdfkit", "@mastra/core", "@mastra/libsql", "@mastra/memory", "@libsql/client", "@copilotkit/runtime", "@ag-ui/mastra", "typescript5"],
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // ONNX Runtime files live under a versioned folder, so they can be cached for good.
      { source: "/ort/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
};
export default config;
