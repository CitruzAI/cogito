// AG-UI endpoint: CopilotKit runtime bridging to the local Mastra agent via @ag-ui/mastra.
import { CopilotRuntime, createCopilotRuntimeHandler } from "@copilotkit/runtime/v2";
import { MastraAgent } from "@ag-ui/mastra";
import { mastra } from "@/lib/agent";
import { sessionUser } from "@/lib/auth";
import { scopeGuard } from "@/lib/guardrails/middleware";
import { attachmentsMiddleware } from "@/lib/files/middleware";
import { fileStore } from "@/lib/files/store";
import { recordScopeVerdict, turnMetricsMiddleware } from "@/lib/metrics/turn";
import { classifierConfigFromEnv } from "@/lib/guardrails/classifier";
import type { Verdict } from "@/lib/guardrails/precheck";
import { scopeHealth } from "@/lib/guardrails/health";
import { threadRunner } from "@/lib/threads";
import { airlockTraceMiddleware, innerDoorMiddleware } from "@/lib/airlock/middleware";
import { langfuseMiddleware } from "@/lib/tracing/middleware";

export const runtime = "nodejs";

const guardModel = classifierConfigFromEnv().model;
/**
 * Same log line as the guard's default (category and layer only, never the text), plus the cost for the metrics.
 * A fail-open is also counted and warned about (scopeHealth) and marked on the answer ("Scope check skipped").
 */
function logVerdict(v: Verdict) {
  recordScopeVerdict(v, guardModel);
  if (scopeHealth.observe(v)) return; // logged as a warning there
  if (v.verdict !== "allow" || v.source === "low_confidence") console.log(`[guard] ${v.verdict}${"category" in v ? `:${v.category}` : ""} via ${v.source}${"reason" in v && v.reason ? ` (${v.reason})` : ""} ${v.ms}ms`);
}
export const dynamic = "force-dynamic";

/** The caller, from the session cookie. The proxy already rejects requests without a valid session. */
function callerOf(request: Request) {
  const user = sessionUser(request);
  if (!user) throw new Error("no valid session");
  return user;
}

const copilot = new CopilotRuntime({
  // Runs are stored in SQLite on the volume, so reopening a chat replays it, also after a redeploy.
  runner: threadRunner(),
  // Each browser identity owns its threads: listing, reading, continuing and clearing only reach its own threads.
  identifyUser: callerOf,
  // Every agent run goes through the scope pre-check first (out-of-scope messages get a canned refusal).
  // Memory is keyed by the same caller id, so conversation history stays with that identity.
  agents: ({ request }) => {
    const owner = callerOf(request).id;
    const agents = MastraAgent.getLocalAgents({ mastra, resourceId: owner });
    // Order matters: metrics time the whole run (both Airlock doors included); the trace recorder opens the turn's
    // state and writes the Airlock Trace at the end; Langfuse (when configured) traces the turn; the Outer Door (scope check) reads the user's own words; the
    // Inner Door holds the final answer until it is verified; then attachments become text notes for the model.
    for (const a of Object.values(agents)) {
      a.use(turnMetricsMiddleware(owner), airlockTraceMiddleware(), langfuseMiddleware(owner), scopeGuard(undefined, logVerdict), innerDoorMiddleware(owner), attachmentsMiddleware(owner, fileStore));
    }
    return agents;
  },
});

const handler = createCopilotRuntimeHandler({ runtime: copilot, basePath: "/api/copilotkit" });

export const GET = handler;
export const POST = handler;
