/** @file Count image guard outcomes without retaining terminal data or handler identities. */
import type {SixelRasterDecision} from './sixel-raster-policy';

type Rejection = Extract<SixelRasterDecision, {status: 'rejected'}>;
const increment = (count: number) => Math.min(count + 1, 4_294_967_295);

/** Example: diagnosticDimension(Infinity) returns null and oversized lengths saturate at 65535. */
export function diagnosticDimension(length: number) {
  return Number.isSafeInteger(length) ? Math.max(0, Math.min(length, 65_535)) : null;
}

/** Example: call snapshot() to inspect one terminal without resetting its counters. */
export class SixelMetrics {
  private readonly totals = {
    rejected: 0,
    widthRejected: 0,
    heightRejected: 0,
    pixelBudgetRejected: 0,
    suppressedWarnings: 0,
    disabledHandlers: 0
  };

  recordRejection(decision: Rejection, suppressed: boolean) {
    const totals = this.totals;
    totals.rejected = increment(totals.rejected);
    if (suppressed) totals.suppressedWarnings = increment(totals.suppressedWarnings);
    for (const flag of ['widthRejected', 'heightRejected', 'pixelBudgetRejected'] as const) {
      if (decision[flag]) totals[flag] = increment(totals[flag]);
    }
  }

  recordDisabledHandler() {
    this.totals.disabledHandlers = increment(this.totals.disabledHandlers);
  }

  snapshot() {
    return {...this.totals};
  }
}
