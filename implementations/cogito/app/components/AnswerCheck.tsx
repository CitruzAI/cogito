"use client";

import { useEffect, useState, useSyncExternalStore, type ComponentProps } from "react";
import { CopilotChatAssistantMessage } from "@copilotkit/react-core/v2";
import { outputProvenance, turnFor, type ChatMessage } from "@/lib/validation/turn";
import { BADGES, verifiedBadge, type Provenance } from "@/lib/airlock/badges";
import { createCheckStore, turnKey } from "@/lib/validation/check-store";
import type { ClaimCheck, Validation } from "@/lib/validation/validator";
import { CheckSeal, Exclaim, MinusCircle } from "./Icons";
import { RefusalCard } from "./RefusalCard";
import { DeclineNote } from "./DeclineNote";
import { parsePartialNote, parseRefusal } from "@/lib/scope";
import { finalAnswerTurn, type ExtraCost } from "@/lib/metrics/display";
import { ResponseMeta, useTurnMetrics } from "./TurnMetrics";
import type { AirlockTurn } from "@/lib/airlock/store";

type Config = { enabled: boolean; mode: "auto" | "manual" };
const OFF: Config = { enabled: false, mode: "manual" };
// Resolved once per page load and kept, so a remounted message renders its check area on the first frame.
let config: Config | undefined;
let configP: Promise<Config> | undefined;
const getConfig = () =>
  (configP ??= fetch("/api/validate")
    .then((r) => (r.ok ? r.json() : OFF))
    .catch(() => OFF)
    .then((c: Config) => (config = c)));

// One request per answer content per page load, shared by every copy of the message (see check-store.ts).
const store = createCheckStore((turn) =>
  fetch("/api/validate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(turn) })
    .then((r) => (r.ok ? r.json() : { status: "not_checked", reason: "error" }))
    .catch(() => ({ status: "not_checked", reason: "error" })),
);

const VERDICT_LABEL: Record<ClaimCheck["verdict"], string> = {
  supported: "Matches the data",
  contradicted: "Conflicts with the data",
  not_in_data: "Not in the data",
  uncertain: "Unsure",
};

const pct = (n: number) => `${Math.round(n * 100)}%`;
// Short form for the badge ("0.8s"), exact form for the panel and tooltips ("835 ms").
const secs = (ms: number) => (ms < 100 ? "<0.1s" : `${(ms / 1000).toFixed(1)}s`);
const exact = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`);
function Took({ result }: { result: Validation }) {
  if (result.durationMs == null) return null;
  const upstream = result.upstreamMs != null ? `; model call ${exact(result.upstreamMs)}` : "";
  const tip = `Check took ${exact(result.durationMs)} on the server${upstream}${result.cached ? " (result reused from an earlier check)" : ""}`;
  return <span className="check-time" title={tip}><span className="sr-only">· </span>{secs(result.durationMs)}{result.cached ? " · cached" : ""}</span>;
}

function Icon({ kind }: { kind: "ok" | "warn" | "off" }) {
  const Glyph = kind === "ok" ? CheckSeal : kind === "warn" ? Exclaim : MinusCircle;
  return <Glyph size={15} strokeWidth={2} />;
}

export function CheckBadge({ result, requested = false, provenance = [] }: { result: Validation | "pending"; requested?: boolean; provenance?: Provenance[] }) {
  if (result === "pending") {
    return <div className="check" data-state="pending" role="status"><span className="check-dot" aria-hidden="true" />Checking against the data…</div>;
  }
  if (result.status === "no_claims") {
    // After an explicit click, say so instead of silently removing the button.
    return requested ? <div className="check" data-state="off" title="This answer has no numbers or named facts to compare with the code results."><Icon kind="off" />Nothing to check</div> : null;
  }
  if (result.status === "not_checked") {
    if (result.reason === "disabled") return null;
    const why = result.reason === "limit" ? "Today's checking limit has been reached." : "Checking wasn't available for this answer.";
    return <div className="check" data-state="off" title={why}><Icon kind="off" />Not checked<Took result={result} /></div>;
  }
  const flagged = result.claims.filter((c) => c.verdict !== "supported");
  // Badge names from SPEC.md. The manual check keeps the prose, so a failed check reads "Unverified" without "Raw Data Only".
  const label = result.status === "verified" ? verifiedBadge(provenance) : result.status === "partly" ? "Partly verified" : BADGES.unverified.split(" / ")[0];
  const sub =
    result.status === "verified"
      ? flagged.length
        ? `${result.claims.length - flagged.length} of ${result.claims.length} claims match the code results`
        : `${result.claims.length} ${result.claims.length > 1 ? "claims match" : "claim matches"} the code results`
      : `${flagged.length} of ${result.claims.length} claims need a look`;
  const ordered = [...flagged, ...result.claims.filter((c) => c.verdict === "supported")];
  return (
    <details className="check" data-state={result.status}>
      <summary title="Each factual claim in this answer was checked against the results of the code it ran.">
        <Icon kind={result.status === "verified" ? "ok" : "warn"} />
        <span className="check-label">{label}</span>
        <span className="check-meta">{sub} · {pct(result.confidence)} confidence</span>
        <Took result={result} />
      </summary>
      <ul className="check-claims">
        {ordered.map((c, i) => (
          <li key={i} data-verdict={c.verdict}>
            <span className="check-verdict">{VERDICT_LABEL[c.verdict]}</span>
            <span className="check-claim">{c.claim}</span>
            {c.confidence > 0 && <span className="check-conf">{pct(c.confidence)}</span>}
          </li>
        ))}
        {result.skippedClaims > 0 && <li className="check-more">{result.skippedClaims} more claim{result.skippedClaims > 1 ? "s" : ""} not checked</li>}
        {result.durationMs != null && (
          <li className="check-more">
            Checked {result.claims.length} claim{result.claims.length > 1 ? "s" : ""} in {exact(result.durationMs)}
            {result.cached ? " · result reused from an earlier check" : ""}
          </li>
        )}
      </ul>
    </details>
  );
}

function AnswerCheck({ messageId, messages, isRunning }: { messageId: string; messages: ChatMessage[]; isRunning?: boolean }) {
  const [cfg, setCfg] = useState<Config | undefined>(config);
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const turn = isRunning ? null : turnFor(messageId, messages);
  const key = turn ? turnKey(turn) : null;

  useEffect(() => { if (!cfg) getConfig().then(setCfg); }, [cfg]);
  useEffect(() => {
    if (cfg?.enabled && cfg.mode === "auto" && turn) store.start(turn, { id: messageId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg, key]);

  if (!cfg?.enabled || !turn) return null;
  const result = store.get(turn, messageId);
  // The button shows only while no check exists for this content, so it can't come back mid-check.
  if (!result) {
    if (cfg.mode !== "manual") return null;
    return <button type="button" className="check check-ask" onClick={() => store.start(turn, { byUser: true, id: messageId })}><Icon kind="ok" />Check this answer</button>;
  }
  return <CheckBadge result={result} requested={store.wasRequested(turn, messageId)} provenance={outputProvenance(turn.outputs)} />;
}

/** The Inner Door's badge for this answer (checked on the server before the answer was shown). */
export function AirlockBadge({ airlock }: { airlock: AirlockTurn }) {
  const verified = airlock.badge === BADGES.verifiedInternal || airlock.badge === BADGES.verifiedWeb || airlock.badge === BADGES.verifiedUpload;
  const last = airlock.attempts?.at(-1);
  const corrected = verified && (airlock.attempts?.length ?? 0) > 1;
  const sub = verified
    ? `${corrected ? "Corrected once, then checked" : "Checked"} against the code results${last ? ` · ${pct(last.confidence)} confidence` : ""}`
    : airlock.failedClosed === "unavailable" ? "The check couldn't run, so only the raw data is shown"
    : airlock.failedClosed === "no_data" ? "No code ran successfully"
    : "The written answer didn't match the code results";
  const flagged = airlock.attempts?.flatMap((a) => a.mismatches.map((m) => ({ attempt: a.attempt, m }))) ?? [];
  return (
    <details className="check" data-state={verified ? "verified" : "unverified"}>
      <summary title="The Inner Door checked this answer against the results of the code it ran, before it was shown.">
        <Icon kind={verified ? "ok" : "warn"} />
        <span className="check-label">{airlock.badge}</span>
        <span className="check-meta">{sub}</span>
      </summary>
      <ul className="check-claims">
        {airlock.badge === BADGES.verifiedWeb && <li className="check-more">Uses web results (untrusted third-party text), and possibly your uploaded files.</li>}
        {airlock.badge === BADGES.verifiedUpload && <li className="check-more">Uses your uploaded files, which are treated as untrusted content.</li>}
        {flagged.map((f, i) => (
          <li key={i} data-verdict="contradicted"><span className="check-verdict">Draft {f.attempt}</span><span className="check-claim">{f.m}</span></li>
        ))}
        {flagged.length === 0 && <li className="check-more">Every claim matched the code results.</li>}
      </ul>
    </details>
  );
}

/** The answer check's own model call, when it made one, for the cost tooltip. */
function checkCost(messageId: string, messages: ChatMessage[], running: boolean): ExtraCost[] {
  const turn = running ? null : turnFor(messageId, messages);
  const r = turn ? store.get(turn, messageId) : undefined;
  if (!r || r === "pending" || r.status === "no_claims" || r.status === "not_checked") return [];
  return [{ label: "Answer check", model: r.model, costUsd: r.cached ? 0 : r.costUsd ?? null, ...(r.cached ? { note: "reused" } : {}) }];
}

/** The default assistant message, plus the check badge under a final, code-backed answer. */
function AssistantWithCheck(props: ComponentProps<typeof CopilotChatAssistantMessage>) {
  const messages = (props.messages ?? []) as ChatMessage[];
  // Only the message currently streaming counts as running; earlier answers keep their badges.
  const running = !!props.isRunning && messages.at(-1)?.id === props.message.id;
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  // Response time and cost, next to Copy on the turn's final answer once it has finished.
  const metrics = useTurnMetrics(running ? null : finalAnswerTurn(props.message.id, messages));
  // Out-of-scope replies become the refusal card, and are never fact-checked.
  const refusal = parseRefusal(typeof props.message.content === "string" ? props.message.content : "");
  if (refusal === "partial") return null;
  if (refusal) return <RefusalCard refusal={refusal} />;
  // A mixed request: the short note about the declined part, before the answer to the rest.
  const note = parsePartialNote(typeof props.message.content === "string" ? props.message.content : "");
  if (note === "partial") return null;
  if (note) return <DeclineNote note={note} />;
  return (
    <>
      <CopilotChatAssistantMessage
        {...props}
        additionalToolbarItems={<>{props.additionalToolbarItems}{metrics ? <ResponseMeta metrics={metrics} extra={checkCost(props.message.id, messages, running)} /> : null}</>}
      />
      {metrics?.airlock ? <AirlockBadge airlock={metrics.airlock} /> : <AnswerCheck messageId={props.message.id} messages={messages} isRunning={running} />}
    </>
  );
}

// The chat's slot type expects the component's static sub-components too, so carry them over.
export const AssistantMessageWithCheck = Object.assign(AssistantWithCheck, CopilotChatAssistantMessage);
