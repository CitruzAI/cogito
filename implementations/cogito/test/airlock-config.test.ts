import { test } from "node:test";
import assert from "node:assert/strict";
import { firstValueFrom, Observable, toArray } from "rxjs";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/core";
import type { AbstractAgent } from "@ag-ui/client";
import { configFromEnv, DEFAULT_CONFIG } from "../lib/airlock/config";
import { ALL_BADGES, BADGES, outerDoorDecision, rejectedBadge, verifiedBadge } from "../lib/airlock/badges";
import { scopeGuard } from "../lib/guardrails/middleware";
import { outputProvenance } from "../lib/validation/turn";

test("config: defaults are every layer on, 2 code retries, 1 verify retry", () => {
  assert.deepEqual({ ...DEFAULT_CONFIG }, { enableOuterDoor: true, enableTypeCheck: true, enableInnerDoor: true, maxCodeRetries: 2, maxVerifyRetries: 1 });
  assert.deepEqual(configFromEnv({}), { ...DEFAULT_CONFIG });
});

test("config: each layer can be switched off from env, bad values keep the default", () => {
  const c = configFromEnv({ AIRLOCK_OUTER_DOOR: "off", AIRLOCK_TYPECHECK: "false", AIRLOCK_INNER_DOOR: "0", AIRLOCK_MAX_CODE_RETRIES: "1", AIRLOCK_MAX_VERIFY_RETRIES: "0" });
  assert.deepEqual(c, { enableOuterDoor: false, enableTypeCheck: false, enableInnerDoor: false, maxCodeRetries: 1, maxVerifyRetries: 0 });
  const bad = configFromEnv({ AIRLOCK_OUTER_DOOR: "maybe", AIRLOCK_MAX_CODE_RETRIES: "-3", AIRLOCK_MAX_VERIFY_RETRIES: "lots" });
  assert.deepEqual(bad, { ...DEFAULT_CONFIG });
});

test("badges: names exactly as in SPEC.md", () => {
  assert.deepEqual([...ALL_BADGES], ["Verified (Internal)", "Verified (Web-Assisted)", "Verified (Upload-Assisted)", "Unverified / Raw Data Only", "Rejected (Scope)", "Rejected (Policy)"]);
  assert.equal(verifiedBadge(["trusted_internal", "trusted_internal"]), BADGES.verifiedInternal);
  assert.equal(verifiedBadge(["trusted_internal", "tainted_web"]), BADGES.verifiedWeb);
  assert.equal(verifiedBadge([]), BADGES.verifiedInternal);
  assert.equal(verifiedBadge(["trusted_internal", "tainted_upload"]), BADGES.verifiedUpload);
  assert.equal(verifiedBadge(["tainted_upload", "tainted_web"]), BADGES.verifiedWeb, "web wins over uploads");
});

test("badges: scope check verdicts map to Outer Door decisions", () => {
  assert.equal(outerDoorDecision("allow"), "ALLOW");
  assert.equal(outerDoorDecision("partial"), "ALLOW");
  assert.equal(outerDoorDecision("deny"), "DENY_SCOPE");
  assert.equal(outerDoorDecision("too_long"), "DENY_POLICY");
  assert.equal(rejectedBadge("DENY_SCOPE"), "Rejected (Scope)");
  assert.equal(rejectedBadge("DENY_POLICY"), "Rejected (Policy)");
  assert.equal(rejectedBadge("ALLOW"), null);
});

test("outer door off: the scope check is never called and the agent runs", async () => {
  const input = { threadId: "t", runId: "r", messages: [{ id: "u", role: "user", content: "should I buy Tesla stock?" }], tools: [], context: [], state: {}, forwardedProps: {} } as unknown as RunAgentInput;
  let checked = false;
  let ran = false;
  const agent = { run: () => { ran = true; return new Observable<BaseEvent>((s) => { s.next({ type: EventType.RUN_STARTED } as BaseEvent); s.complete(); }); } } as unknown as AbstractAgent;
  const guard = scopeGuard(async () => { checked = true; return { verdict: "deny", category: "finance", source: "rule", ms: 0 }; }, () => {}, () => ({ enableOuterDoor: false }));
  const events = await firstValueFrom(guard(input, agent).pipe(toArray()));
  assert.equal(checked, false);
  assert.equal(ran, true);
  assert.equal(events[0].type, EventType.RUN_STARTED);
});

test("manual answer check: web sources in an output mark it tainted", () => {
  assert.deepEqual(outputProvenance([JSON.stringify({ ok: true, result: 1 }), JSON.stringify({ ok: true, result: 2, sources: [{ url: "https://x" }] }), "not json"]), ["trusted_internal", "tainted_web", "trusted_internal"]);
});
