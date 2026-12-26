/** @file Constant-size aggregates for terminal restore outcomes. */
import type {RestoreReportEvent} from './output-restore-barrier';

/** Saturates local aggregate values. Example: boundedMetric(-1) returns 0. */
export const boundedMetric = (value: number): number =>
  Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) : 0;

/** Aggregates restore outcomes without session labels. Example: metrics.record(event). */
export class RestoreMetrics {
  private outcomes = {revealed: 0, timeout: 0, closed: 0};
  private latency = {count: 0, totalMs: 0, maxMs: 0};
  record(event: RestoreReportEvent): void {
    if (event.kind === 'requested' || event.kind === 'barrier') return;
    this.outcomes[event.kind] = boundedMetric(this.outcomes[event.kind] + 1);
    if (event.kind === 'closed') return;
    const ms = boundedMetric(event.latencyMs);
    this.latency.count = boundedMetric(this.latency.count + 1);
    this.latency.totalMs = boundedMetric(this.latency.totalMs + ms);
    this.latency.maxMs = Math.max(this.latency.maxMs, ms);
  }
  /** Returns independent copies. Example: metrics.snapshot().outcomes.timeout. */
  snapshot() {
    return {outcomes: {...this.outcomes}, latency: {...this.latency}};
  }
}
