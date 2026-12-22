/** @file Bounded main-process PTY backpressure metrics and transition logs. */
import type {OutputDiagnosticsConfig} from '@shared/types/output-diagnostics';
import type {SessionId} from '@shared/types/common';

export const OUTPUT_LOG_INTERVAL_MS = 1000;

export type BackpressureObservation = {
  uid: string;
  transition: 'paused' | 'resumed' | 'reapplied';
  producedBytes: number;
  acknowledgedBytes: number;
  pendingBytes: number;
};

export type BackpressureWarningCategory = 'invalid-payload' | 'out-of-range-ack';
export type BackpressureWarning = {category: BackpressureWarningCategory; uid?: SessionId};
export type SessionOutputBarrierOutcome = 'barrier-emitted' | 'session-closed' | 'failed';
export type SessionOutputBarrierTiming = {
  operation: 'session-output-barrier';
  outcome: SessionOutputBarrierOutcome;
  elapsedMs: number;
};

export type BackpressureDiagnosticsPorts = {
  config: OutputDiagnosticsConfig;
  now: () => number;
  info: (event: BackpressureObservation) => void;
  warn?: (event: BackpressureWarning) => void;
  debug: (event: BackpressureObservation | BackpressureSummary | SessionOutputBarrierTiming) => void;
};

export type BackpressureDiagnosticsPort = Pick<
  BackpressureDiagnostics,
  'recordBackpressure' | 'recordRejectedIpc' | 'beginSessionOutputBarrier'
>;

const bounded = (value: number): number =>
  Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) : 0;
const increment = (value: number): number => bounded(value + 1);
const NOOP_BARRIER_FINISHER: (outcome: SessionOutputBarrierOutcome) => void = () => {};

/** Aggregates transitions without retaining session identifiers. */
export class BackpressureMetrics {
  private pauses = 0;
  private resumes = 0;
  private reapplies = 0;
  private invalidPayloads = 0;
  private outOfRangeAcks = 0;
  private pendingBytes = 0;
  private peakPendingBytes = 0;

  record(event: BackpressureObservation): BackpressureObservation {
    this.pendingBytes = bounded(event.pendingBytes);
    this.peakPendingBytes = Math.max(this.peakPendingBytes, this.pendingBytes);
    if (event.transition === 'reapplied') this.reapplies = increment(this.reapplies);
    else if (event.transition === 'paused') this.pauses = increment(this.pauses);
    else this.resumes = increment(this.resumes);
    return {
      uid: event.uid,
      transition: event.transition,
      producedBytes: bounded(event.producedBytes),
      acknowledgedBytes: bounded(event.acknowledgedBytes),
      pendingBytes: this.pendingBytes
    };
  }

  recordWarning(category: BackpressureWarningCategory): void {
    if (category === 'invalid-payload') this.invalidPayloads = increment(this.invalidPayloads);
    else this.outOfRangeAcks = increment(this.outOfRangeAcks);
  }

  /** Returns copies of aggregate metrics without session identifiers. */
  snapshot() {
    return {
      pauses: this.pauses,
      resumes: this.resumes,
      reapplies: this.reapplies,
      invalidPayloads: this.invalidPayloads,
      outOfRangeAcks: this.outOfRangeAcks,
      lastPendingBytes: this.pendingBytes,
      peakPendingBytes: this.peakPendingBytes
    };
  }
}

export type BackpressureSummary = ReturnType<BackpressureMetrics['snapshot']> & {
  kind: 'summary';
  suppressedInfoLogs: number;
  suppressedWarningLogs: number;
  suppressedBarrierSpans: number;
};

export type BackpressureDebugEvent = BackpressureObservation | BackpressureSummary | SessionOutputBarrierTiming;

/** Applies bounded logging policy to main-process backpressure transitions. */
export class BackpressureLogger {
  // Keep the per-category intervals local. The renderer samples completed
  // restores independently and shares only configuration types with this process.
  private suppressedInfoLogs = 0;
  private suppressedWarningLogs = 0;
  private suppressedBarrierSpans = 0;
  private lastInfoAt = Number.NEGATIVE_INFINITY;
  private lastBarrierSpanAt = Number.NEGATIVE_INFINITY;
  private lastSummaryAt = Number.NEGATIVE_INFINITY;
  private readonly lastWarningAt: Record<BackpressureWarningCategory, number> = {
    'invalid-payload': Number.NEGATIVE_INFINITY,
    'out-of-range-ack': Number.NEGATIVE_INFINITY
  };

  constructor(private readonly ports: BackpressureDiagnosticsPorts) {}

  recordBackpressure(event: BackpressureObservation, metrics: ReturnType<BackpressureMetrics['snapshot']>): void {
    const now = this.ports.now();
    if (event.transition === 'reapplied') {
      if (this.ports.config.debugEnabled) this.ports.debug(event);
    } else if (now - this.lastInfoAt < OUTPUT_LOG_INTERVAL_MS) {
      this.suppressedInfoLogs = increment(this.suppressedInfoLogs);
    } else {
      this.lastInfoAt = now;
      this.ports.info(event);
    }
    this.emitSummary(now, metrics);
  }

  recordWarning(event: BackpressureWarning, metrics: ReturnType<BackpressureMetrics['snapshot']>): void {
    const now = this.ports.now();
    if (now - this.lastWarningAt[event.category] < OUTPUT_LOG_INTERVAL_MS) {
      this.suppressedWarningLogs = increment(this.suppressedWarningLogs);
    } else {
      this.lastWarningAt[event.category] = now;
      this.ports.warn?.(event);
    }
    this.emitSummary(now, metrics);
  }

  recordBarrierTiming(event: SessionOutputBarrierTiming, metrics: ReturnType<BackpressureMetrics['snapshot']>): void {
    const now = this.ports.now();
    if (!this.ports.config.debugEnabled) return;
    if (now - this.lastBarrierSpanAt < OUTPUT_LOG_INTERVAL_MS) {
      this.suppressedBarrierSpans = increment(this.suppressedBarrierSpans);
    } else {
      this.lastBarrierSpanAt = now;
      this.ports.debug(event);
    }
    this.emitSummary(now, metrics);
  }

  private emitSummary(now: number, metrics: ReturnType<BackpressureMetrics['snapshot']>): void {
    if (!this.ports.config.debugEnabled || now - this.lastSummaryAt < OUTPUT_LOG_INTERVAL_MS) return;
    this.lastSummaryAt = now;
    this.ports.debug({
      kind: 'summary',
      ...metrics,
      suppressedInfoLogs: this.suppressedInfoLogs,
      suppressedWarningLogs: this.suppressedWarningLogs,
      suppressedBarrierSpans: this.suppressedBarrierSpans
    });
  }

  get suppressed(): number {
    return this.suppressedInfoLogs;
  }

  get suppressedWarnings(): number {
    return this.suppressedWarningLogs;
  }

  get suppressedSpans(): number {
    return this.suppressedBarrierSpans;
  }
}

/** Coordinates constant-size aggregates and rate-limited PTY transition logs.
 * Example: diagnostics.recordBackpressure(event); diagnostics.snapshot().pauses.
 */
export class BackpressureDiagnostics {
  private readonly metrics = new BackpressureMetrics();
  private readonly logger: BackpressureLogger;

  constructor(private readonly ports: BackpressureDiagnosticsPorts) {
    this.logger = new BackpressureLogger(ports);
  }

  /** Records a pause, resume or PTY replacement. Example: recordBackpressure(event). */
  recordBackpressure(event: BackpressureObservation): void {
    const record = this.metrics.record(event);
    this.logger.recordBackpressure(record, this.metrics.snapshot());
  }

  /** Warns about a rejected output request without its payload.
   * Example: diagnostics.recordRejectedIpc({category: 'invalid-payload', uid}).
   */
  recordRejectedIpc(event: BackpressureWarning): void {
    this.metrics.recordWarning(event.category);
    this.logger.recordWarning(event, this.metrics.snapshot());
  }

  /** Starts one synchronous main-process output barrier span.
   * Example: diagnostics.beginSessionOutputBarrier()('barrier-emitted').
   */
  beginSessionOutputBarrier(): (outcome: SessionOutputBarrierOutcome) => void {
    if (!this.ports.config.debugEnabled) return NOOP_BARRIER_FINISHER;
    const startedAt = this.ports.now();
    let isFinished = false;
    return (outcome) => {
      if (isFinished) return;
      isFinished = true;
      const timing = {
        operation: 'session-output-barrier' as const,
        outcome,
        elapsedMs: bounded(Math.round(this.ports.now() - startedAt))
      };
      const metrics = this.metrics.snapshot();
      this.logger.recordBarrierTiming(timing, metrics);
    };
  }

  /** Returns aggregate metrics without session identifiers. */
  snapshot() {
    return {
      ...this.metrics.snapshot(),
      suppressedInfoLogs: this.logger.suppressed,
      suppressedWarningLogs: this.logger.suppressedWarnings,
      suppressedBarrierSpans: this.logger.suppressedSpans
    };
  }
}

export type BackpressureDiagnosticsSnapshot = ReturnType<BackpressureDiagnostics['snapshot']>;
