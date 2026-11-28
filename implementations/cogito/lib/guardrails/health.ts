// Makes a fail-open scope check visible. When the classifier errors or times out the message still goes through
// (the system prompt's rules apply), but now each one is counted per day in the app database, logged as a warning,
// raised as an alert line when it keeps happening, marked on the answer's metrics, and reported by GET /api/health.
import { appCounters, dayKey, type DailyCounters } from "../durable";
import type { Verdict } from "./precheck";

export const FAIL_OPEN_COUNTER = "scope_fail_open";
/** After this many fail-opens in a row (no successful check in between), every further one logs an alert line. */
export const ALERT_AFTER = 3;

export type ScopeHealth = {
  /** False when the classifier is switched off by config (no OpenRouter key or GUARD_CLASSIFIER=off). */
  enabled: boolean;
  failOpenToday: number;
  consecutiveFailOpens: number;
  lastFailOpenAt: string | null;
  lastReason: string | null;
  /** "ok", "degraded" (some fail-opens today) or "down" (the last ALERT_AFTER+ checks all failed). */
  status: "ok" | "degraded" | "down" | "disabled";
};

export class ScopeCheckHealth {
  private consecutive = 0;
  private lastAt: Date | null = null;
  private lastReason: string | null = null;

  constructor(
    private readonly counters: () => DailyCounters = appCounters,
    private readonly now: () => Date = () => new Date(),
    private readonly warn: (line: string) => void = (l) => console.warn(l),
  ) {}

  /** Call with every verdict. Returns true when this verdict was a fail-open that should be flagged on the answer. */
  observe(v: Verdict): boolean {
    if (v.verdict !== "allow" || v.source !== "fail_open") {
      // Any verdict that came from a working classifier ends a streak; rules and empty messages say nothing about it.
      if (v.source === "classifier" || v.source === "low_confidence") this.consecutive = 0;
      return false;
    }
    if (v.reason === "disabled") return false; // switched off on purpose; reported by enabled: false
    this.consecutive++;
    this.lastAt = this.now();
    this.lastReason = v.reason ?? "error";
    try {
      this.counters().add(FAIL_OPEN_COUNTER, dayKey(this.lastAt), 1);
    } catch (e) {
      this.warn(`[guard] could not count a fail-open: ${(e as Error).message}`);
    }
    this.warn(`[guard] WARN scope check failed (${this.lastReason}) after ${v.ms}ms; message let through on the prompt rules only`);
    if (this.consecutive >= ALERT_AFTER) {
      this.warn(`[guard] ALERT scope check has failed ${this.consecutive} times in a row (last: ${this.lastReason}); the second layer is effectively off`);
    }
    return true;
  }

  snapshot(enabled: boolean): ScopeHealth {
    let today = 0;
    try { today = this.counters().get(FAIL_OPEN_COUNTER, dayKey(this.now())); } catch { /* report what we have */ }
    const status = !enabled ? "disabled" : this.consecutive >= ALERT_AFTER ? "down" : today > 0 ? "degraded" : "ok";
    return {
      enabled,
      failOpenToday: today,
      consecutiveFailOpens: this.consecutive,
      lastFailOpenAt: this.lastAt?.toISOString() ?? null,
      lastReason: this.lastReason,
      status,
    };
  }
}

export const scopeHealth = new ScopeCheckHealth();
