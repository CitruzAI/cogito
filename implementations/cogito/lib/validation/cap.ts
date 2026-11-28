// Per-day spend cap for answer validation. Resets at midnight Asia/Kolkata. The route passes the app's SQLite
// counters, so the day's spend survives restarts and redeploys; without counters (tests) it lives in memory.
import { dayKey, memoryCounters, type DailyCounters } from "../durable";

export class SpendCap {
  constructor(
    readonly limitUsd: number,
    private readonly now: () => Date = () => new Date(),
    private readonly counters: DailyCounters = memoryCounters(),
    private readonly name = "answer_check_usd",
  ) {}

  private day() { return dayKey(this.now()); }

  /** Reserve an estimated cost before calling out. Returns false (and reserves nothing) if it would exceed the cap. */
  reserve(estimateUsd: number): boolean {
    if (!(this.limitUsd > 0)) return false;
    return this.counters.tryAdd(this.name, this.day(), estimateUsd, this.limitUsd);
  }

  /** Replace a reservation with the actual cost reported by the provider (or keep the estimate if unknown). */
  settle(estimateUsd: number, actualUsd: number | undefined) {
    if (typeof actualUsd === "number" && Number.isFinite(actualUsd) && actualUsd >= 0) this.counters.add(this.name, this.day(), actualUsd - estimateUsd);
  }

  get spentUsd() { return this.counters.get(this.name, this.day()); }
}
