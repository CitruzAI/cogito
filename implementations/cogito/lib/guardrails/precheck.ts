// Input pre-check that runs before the agent (and so before any tool). Layers, in order:
//   1. rule prefilter: unambiguous wording is declined at once, at no cost (titles and music talk are deferred);
//   2. decision-model classifier (Microsoft-Decision-1.1, Bison-1 on 429/5xx): everything else gets one small classification call per chunk;
//      a decline below cfg.minConfidence is not trusted: the message goes to the main LLM, which can still decline;
//   3. if the classifier is off or fails, the message is ALLOWED through (fail open) and the system-prompt
//      scope rules plus the web.search guard still apply. A broken classifier must not take the whole
//      assistant down, and the rules have already caught the obvious cases.
// Mixed messages ("chart store sales, and should I buy Tesla?") come back as "partial": the agent answers the
// in-scope part and the user gets a short note about the rest. A rule hit on a multi-part message asks the
// classifier whether there is an in-scope part; if the classifier can't say, the rule's full refusal stands.
// Messages too long to classify fully (over MAX_CLASSIFIED_CHARS after collapsing repeats) are "too_long":
// that is fail CLOSED on purpose, because only padding attacks need that much text in this app.
import { looksMultiPart, ruleCheck } from "./rules";
import { classifierChunks, classify, type ClassifierConfig, type ClassifierResult } from "./classifier";
import type { DeniedCategory } from "../scope";

/** confidence: the decision's calibrated confidence (1 for a rule or length decision; absent when nothing decided). */
export type Verdict = (
  | { verdict: "deny"; category: DeniedCategory; source: "rule" | "classifier"; costUsd?: number; ms: number; model?: string }
  | { verdict: "partial"; category: DeniedCategory; source: "rule" | "classifier"; costUsd?: number; ms: number; model?: string }
  | { verdict: "too_long"; source: "length"; chars: number; ms: number }
  | { verdict: "allow"; source: "classifier" | "low_confidence" | "fail_open" | "empty"; reason?: string; costUsd?: number; ms: number; model?: string }
) & { confidence?: number };

type Part = { type?: string; text?: string };
type Msg = { role: string; content?: unknown };

export const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? (content as Part[]).map((p) => (p?.type === "text" || p?.text ? p.text ?? "" : "")).join(" ") : "";

/** The latest user message and the one before it (context for follow-ups like "and Tesla?"). */
export function lastUserTurns(messages: Msg[]): { message: string; context?: string } {
  const users = messages.filter((m) => m.role === "user").map((m) => textOf(m.content).trim()).filter(Boolean);
  return { message: users.at(-1) ?? "", context: users.at(-2) };
}

export type PrecheckDeps = {
  cfg: ClassifierConfig;
  classify?: (message: string, context: string | undefined, cfg: ClassifierConfig) => Promise<ClassifierResult>;
};

/** `model` is set only when the fallback decision model answered (so the metrics name the model that was billed). */
type Combined = { ok: false; error: string; ms: number; costUsd?: number; model?: string } | { ok: true; verdict: "allow" | DeniedCategory; mixed: boolean; unsure: boolean; confidence: number; ms: number; costUsd?: number; model?: string };

/** Classify every chunk in parallel. Any confident decline wins; a decline next to an allowed chunk counts as mixed.
 *  A decline below cfg.minConfidence counts as allowed (unsure), so a doubtful call never refuses on its own. */
async function classifyAll(chunks: string[], context: string | undefined, deps: PrecheckDeps): Promise<Combined> {
  const run = deps.classify ?? ((m, c, cfg) => classify(m, c, cfg));
  const rs = await Promise.all(chunks.map((c) => run(c, context, deps.cfg)));
  const costUsd = rs.reduce((n, r) => n + (r.ok ? r.costUsd ?? 0 : 0), 0) || undefined;
  const ms = Math.max(...rs.map((r) => r.ms));
  const fellBack = rs.find((r) => r.ok && r.model && r.model !== deps.cfg.model);
  const m = fellBack && fellBack.ok ? { model: fellBack.model } : {};
  const confident = (r: Extract<ClassifierResult, { ok: true }>) => r.verdict === "allow" || r.confidence >= deps.cfg.minConfidence;
  const unsure = rs.some((r) => r.ok && !confident(r));
  const deny = rs.find((r): r is Extract<ClassifierResult, { ok: true }> => r.ok && r.verdict !== "allow" && confident(r));
  if (deny) {
    const mixed = rs.some((r) => r.ok && (r.verdict === "allow" || !confident(r) || r.mixed));
    return { ok: true, verdict: deny.verdict, mixed, unsure, confidence: deny.confidence, ms, costUsd, ...m };
  }
  const failed = rs.find((r) => !r.ok);
  if (failed && !failed.ok) return { ok: false, error: failed.error, ms, costUsd, ...m };
  // Allowed: the least confident "allow", or, if only doubtful declines came back, how doubtful they were.
  const oks = rs.filter((r): r is Extract<ClassifierResult, { ok: true }> => r.ok);
  const allows = oks.filter((r) => r.verdict === "allow").map((r) => r.confidence);
  const confidence = allows.length ? Math.min(...allows) : Math.round((1 - Math.max(...oks.map((r) => r.confidence))) * 100) / 100;
  return { ok: true, verdict: "allow", mixed: false, unsure, confidence, ms, costUsd, ...m };
}

export async function precheck(messages: Msg[], deps: PrecheckDeps): Promise<Verdict> {
  const { message, context } = lastUserTurns(messages);
  if (!message) return { verdict: "allow", source: "empty", confidence: 1, ms: 0 };
  const hit = ruleCheck(message);
  if (hit && !looksMultiPart(message)) return { verdict: "deny", category: hit.category, source: "rule", confidence: 1, ms: 0 };
  const chunks = classifierChunks(message);
  if (!chunks) return hit ? { verdict: "deny", category: hit.category, source: "rule", confidence: 1, ms: 0 } : { verdict: "too_long", source: "length", chars: message.length, confidence: 1, ms: 0 };
  const r = await classifyAll(chunks, context, deps);
  if (hit) {
    // The rule already decided "declined"; the classifier only says whether another part is answerable.
    // If it disagrees (allow) or fails, the rule's full refusal stands.
    const mixed = r.ok && r.mixed;
    return { verdict: mixed ? "partial" : "deny", category: hit.category, source: "rule", confidence: 1, costUsd: r.costUsd, ms: r.ms, ...(r.model ? { model: r.model } : {}) };
  }
  if (!r.ok) return { verdict: "allow", source: "fail_open", reason: r.error, ms: r.ms };
  const m = r.model ? { model: r.model } : {};
  if (r.verdict === "allow") return { verdict: "allow", source: r.unsure ? "low_confidence" : "classifier", confidence: r.confidence, costUsd: r.costUsd, ms: r.ms, ...m };
  return { verdict: r.mixed ? "partial" : "deny", category: r.verdict, source: "classifier", confidence: r.confidence, costUsd: r.costUsd, ms: r.ms, ...m };
}
