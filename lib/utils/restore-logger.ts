/** @file Privacy-safe, rate-limited terminal restore logging. */
import {OutputLogWindow} from './output-log-window';
import type {OutputDiagnosticsConfig} from '@shared/types/output-diagnostics';
import type {EnrichedTerminalOutputReport} from './output-reporter';
import {boundedMetric} from './restore-metrics';
export type RestoreLog = {
  uid: string;
  kind: EnrichedTerminalOutputReport['kind'];
  token: number;
  completed: number;
  target?: number | undefined;
  latencyMs?: number | undefined;
  received?: number | undefined;
  sequence?: number | undefined;
  restoreCount?: number | undefined;
  revealCount?: number | undefined;
  timeoutCount?: number | undefined;
};
export type RestoreSpan = {
  kind: 'span';
  operation: 'restore' | 'barrier-round-trip';
  phase: 'begin' | 'finish';
  uid: string;
  token: number;
  outcome?: 'received' | 'revealed' | 'timeout' | 'closed';
  elapsedMs?: number;
};
export type RestoreSummary = {
  kind: 'summary';
  outcomes: {revealed: number; timeout: number; closed: number};
  latency: {count: number; totalMs: number; maxMs: number};
  suppressedTimeoutLogs: number;
};
export type RestoreDebugLog = RestoreLog | RestoreSpan | RestoreSummary;
export type RestoreLoggerPorts = {
  config: OutputDiagnosticsConfig;
  now: () => number;
  warn: (event: RestoreLog) => void;
  debug: (event: RestoreDebugLog) => void;
};

/** Logs transitions without retaining session data. Example: logger.record(uid, event). */
export class RestoreLogger {
  private readonly warnings = new OutputLogWindow();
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
    if (this.ports.config.debugEnabled) this.recordSpans(uid, event);
    if (event.kind === 'timeout') {
      this.warnTimeout(record);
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
  private warnTimeout(record: RestoreLog): void {
    if (this.warnings.admit(this.ports.now())) this.ports.warn(record);
    else this.suppressed = boundedMetric(this.suppressed + 1);
  }
  private recordSpans(uid: string, event: EnrichedTerminalOutputReport): void {
    const base = {kind: 'span', uid, token: event.token} as const;
    if (event.kind === 'requested') {
      this.ports.debug({...base, operation: 'restore', phase: 'begin'});
      this.ports.debug({...base, operation: 'barrier-round-trip', phase: 'begin'});
      return;
    }
    const elapsedMs = boundedMetric('latencyMs' in event ? event.latencyMs : 0);
    if (event.kind === 'barrier') {
      this.ports.debug({...base, operation: 'barrier-round-trip', phase: 'finish', outcome: 'received', elapsedMs});
      return;
    }
    this.ports.debug({...base, operation: 'restore', phase: 'finish', outcome: event.kind, elapsedMs});
    if (event.target === undefined) {
      this.ports.debug({...base, operation: 'barrier-round-trip', phase: 'finish', outcome: event.kind, elapsedMs});
    }
  }
  get suppressedTimeoutLogs(): number {
    return this.suppressed;
  }
}
