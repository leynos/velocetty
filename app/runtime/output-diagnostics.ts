/** @file Bounded main-process PTY backpressure metrics and transition logs. */
import type {OutputDiagnosticsConfig} from '@shared/types/output-diagnostics';

export const OUTPUT_LOG_INTERVAL_MS = 1000;

export type BackpressureObservation = {
  uid: string;
  transition: 'paused' | 'resumed' | 'reapplied';
  producedBytes: number;
  acknowledgedBytes: number;
  pendingBytes: number;
};

export type BackpressureDiagnosticsPorts = {
  config: OutputDiagnosticsConfig;
  now: () => number;
  info: (event: BackpressureObservation) => void;
  debug: (event: BackpressureObservation) => void;
};

export type BackpressureDiagnosticsPort = Pick<BackpressureDiagnostics, 'recordBackpressure'>;

const bounded = (value: number): number =>
  Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) : 0;
const increment = (value: number): number => bounded(value + 1);

/** Aggregates transitions without retaining session identifiers. */
export class BackpressureMetrics {
  private pauses = 0;
  private resumes = 0;
  private reapplies = 0;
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

  /** Returns copies of aggregate metrics without session identifiers. */
  snapshot() {
    return {
      pauses: this.pauses,
      resumes: this.resumes,
      reapplies: this.reapplies,
      lastPendingBytes: this.pendingBytes,
      peakPendingBytes: this.peakPendingBytes
    };
  }
}

/** Applies bounded logging policy to main-process backpressure transitions. */
export class BackpressureLogger {
  private suppressedInfoLogs = 0;
  private lastInfoAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly ports: BackpressureDiagnosticsPorts) {}

  record(event: BackpressureObservation): void {
    if (event.transition === 'reapplied') {
      if (this.ports.config.debugEnabled) this.ports.debug(event);
      return;
    }
    const now = this.ports.now();
    if (now - this.lastInfoAt < OUTPUT_LOG_INTERVAL_MS) {
      this.suppressedInfoLogs = increment(this.suppressedInfoLogs);
      return;
    }
    this.lastInfoAt = now;
    this.ports.info(event);
  }

  get suppressed(): number {
    return this.suppressedInfoLogs;
  }
}

/** Coordinates constant-size aggregates and rate-limited PTY transition logs.
 * Example: diagnostics.recordBackpressure(event); diagnostics.snapshot().pauses.
 */
export class BackpressureDiagnostics {
  private readonly metrics = new BackpressureMetrics();
  private readonly logger: BackpressureLogger;

  constructor(ports: BackpressureDiagnosticsPorts) {
    this.logger = new BackpressureLogger(ports);
  }

  /** Records a pause, resume or PTY replacement. Example: recordBackpressure(event). */
  recordBackpressure(event: BackpressureObservation): void {
    const record = this.metrics.record(event);
    this.logger.record(record);
  }

  /** Returns aggregate metrics without session identifiers. */
  snapshot() {
    return {...this.metrics.snapshot(), suppressedInfoLogs: this.logger.suppressed};
  }
}

export type BackpressureDiagnosticsSnapshot = ReturnType<BackpressureDiagnostics['snapshot']>;
