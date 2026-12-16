// Runs once when the server starts, before any route. CopilotKit's runtime reads this variable each time it
// would send telemetry, so setting it here turns telemetry off without a deployment env var. An explicit
// COPILOTKIT_TELEMETRY_DISABLED in the environment still wins.
export async function register() {
  process.env.COPILOTKIT_TELEMETRY_DISABLED ??= "true";
  // Attachment storage: when R2 is configured, check once that the bucket accepts a write, so the deploy
  // log says whether uploads will work (no secrets are logged).
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    // Airlock type-check gate: build the warm language service now, so the first question doesn't wait for it.
    const [{ warmTypecheck }, { bindingTypes }] = await Promise.all([import("./lib/chamber/typecheck"), import("./lib/bindings")]);
    try { console.log(`[typecheck] language service warm in ${warmTypecheck(bindingTypes())} ms`); } catch (e) { console.error("[typecheck] warm-up failed:", (e as Error).message); }
    const { R2BlobStore, probeBlobStore, r2ConfigFromEnv } = await import("./lib/files/blobs");
    const cfg = r2ConfigFromEnv();
    if (!cfg) {
      console.log("[files] attachments stored on the local volume (R2 not configured)");
    } else {
      probeBlobStore(new R2BlobStore(cfg))
        .then(() => console.log(`[files] attachments stored in R2 bucket ${cfg.bucket}: write/read check ok`))
        .catch((e) => console.error(`[files] R2 bucket ${cfg.bucket} check failed: ${(e as Error).message}`));
    }
    // Langfuse: say in the deploy log whether chat turns are traced and the keys work.
    const { langfuseConfigFromEnv, probeLangfuse } = await import("./lib/tracing/langfuse");
    const lf = langfuseConfigFromEnv();
    if (lf) void probeLangfuse(lf).then((line) => console.log(line));
    else console.log("[langfuse] tracing off (no keys)");
  }
}
