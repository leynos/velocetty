/** @file Privacy-safe, rate-limited terminal restore logging. */
import type {OutputDiagnosticsConfig} from '@shared/types/output-diagnostics';
import type {EnrichedTerminalOutputReport} from './output-reporter';
import {boundedMetric} from './restore-metrics';
export const RESTORE_LOG_INTERVAL_MS = 1000;
export type RestoreLog = {
  uid: string;
  kind: EnrichedTerminalOutputReport['kind'];
  token: number;
  completed: number;
  target?: number;
  latencyMs?: number;
  received?: number;
  sequence?: number;
  restoreCount?: number;
  revealCount?: number;
  timeoutCount?: number;
};
export type RestoreLoggerPorts = {
  config: OutputDiagnosticsConfig;
  now: () => number;
  warn: (event: RestoreLog) => void;
  debug: (event: RestoreLog) => void;
};

/** Logs transitions without retaining session data. Example: logger.record(uid, event). */
export class RestoreLogger {
  private lastWarningAt = Number.NEGATIVE_INFINITY;
  private suppressed = 0;
  constructor(private readonly ports: RestoreLoggerPorts) {}
  record(uid: string, event: EnrichedTerminalOutputReport): void {
    const record = {
      uid,
      kind: event.kind,
      token: event.token,
      target: 'target' in event ? event.target : undefined,
      completed: event.completed,
      latencyMs: 'latencyMs' in event ? event.latencyMs : undefined
    };
    if (event.kind === 'timeout') {
      const now = this.ports.now();
      if (now - this.lastWarningAt < RESTORE_LOG_INTERVAL_MS) {
        this.suppressed = boundedMetric(this.suppressed + 1);
        return;
      }
      this.lastWarningAt = now;
      this.ports.warn(record);
      return;
    }
    if (!this.ports.config.debugEnabled) return;
    this.ports.debug({
      ...record,
      received: 'received' in event ? event.received : undefined,
      sequence: boundedMetric(event.sequence),
      restoreCount: boundedMetric(event.restoreCount),
      revealCount: boundedMetric(event.revealCount),
      timeoutCount: boundedMetric(event.timeoutCount)
    });
  }
  get suppressedTimeoutLogs(): number {
    return this.suppressed;
  }
}
