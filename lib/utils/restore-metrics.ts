/** @file Constant-size aggregates for terminal restore outcomes. */
import type {RestoreReportEvent} from './output-restore-barrier';

import {boundedMetric, increment} from '@shared/telemetry-policy';
export {boundedMetric} from '@shared/telemetry-policy';

/** Aggregates restore outcomes without session labels. Example: metrics.record(event). */
export class RestoreMetrics {
  private outcomes = {revealed: 0, timeout: 0, closed: 0};
  private latency = {count: 0, totalMs: 0, maxMs: 0};
  record(event: RestoreReportEvent): void {
    if (event.kind === 'requested' || event.kind === 'barrier') return;
    this.outcomes[event.kind] = increment(this.outcomes[event.kind]);
    if (event.kind === 'closed') return;
    const ms = boundedMetric(event.latencyMs);
    this.latency.count = increment(this.latency.count);
    this.latency.totalMs = boundedMetric(this.latency.totalMs + ms);
    this.latency.maxMs = Math.max(this.latency.maxMs, ms);
  }
  /** Returns independent copies. Example: metrics.snapshot().outcomes.timeout. */
  snapshot() {
    return {outcomes: {...this.outcomes}, latency: {...this.latency}};
  }
}
