/** @file Limits renderer output diagnostics independently for each event category. */
const OUTPUT_LOG_INTERVAL_MS = 1000;

/** Reserves at most one log entry per interval using the caller's monotonic clock.
 * Example: after window.admit(0), window.admit(999) returns false.
 */
export class OutputLogWindow {
  private lastAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly intervalMs = OUTPUT_LOG_INTERVAL_MS) {}

  admit(now: number): boolean {
    if (now - this.lastAt < this.intervalMs) return false;
    this.lastAt = now;
    return true;
  }
}
