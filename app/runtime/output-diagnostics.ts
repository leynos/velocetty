/** @file Bounded local output metrics and privacy-safe transition diagnostics. */
// This host-independent unit is emitted with app/ for the packaged main process
// and bundled into the renderer through its composition-root boundary exception.
export type OutputDiagnosticsEnvironment = Readonly<Record<string, string | undefined>>;
export type OutputDiagnosticsConfig = {debugEnabled: boolean};
export const OUTPUT_LOG_INTERVAL_MS = 1000;

/** Parses the opt-in flag at the process composition boundary.
 * Example: readOutputDiagnosticsConfig({VELOCETTY_OUTPUT_DEBUG: '1'}).
 */
export const readOutputDiagnosticsConfig = (env: OutputDiagnosticsEnvironment): OutputDiagnosticsConfig => ({
  debugEnabled: env.VELOCETTY_OUTPUT_DEBUG === '1'
});
type OutputEventCounters = {sequence?: number; restoreCount?: number; revealCount?: number; timeoutCount?: number};
export type RestoreObservation = {
  kind: 'requested' | 'barrier' | 'revealed' | 'timeout' | 'closed';
  token: number;
  received?: number;
  target?: number;
  completed: number;
  latencyMs?: number;
};
export type BackpressureObservation = {
  uid: string;
  transition: 'paused' | 'resumed' | 'reapplied';
  producedBytes: number;
  acknowledgedBytes: number;
  pendingBytes: number;
};
export type OutputDiagnosticLog = (RestoreObservation & OutputEventCounters & {uid: string}) | BackpressureObservation;
export type OutputDiagnosticsPorts = {
  config: OutputDiagnosticsConfig;
  now: () => number;
  info: (event: OutputDiagnosticLog) => void;
  warn: (event: OutputDiagnosticLog) => void;
  debug: (event: OutputDiagnosticLog) => void;
};
const bounded = (value: number): number =>
  Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, value)) : 0;
const increment = (value: number): number => bounded(value + 1);

/** Stores constant-size aggregate metrics without session or content labels.
 * Example: diagnostics.recordRestore(uid, event); diagnostics.snapshot().outcomes.timeout.
 */
export class OutputDiagnostics {
  private outcomes = {revealed: 0, timeout: 0, closed: 0};
  private pauses = 0;
  private resumes = 0;
  private reapplies = 0;
  private pendingBytes = 0;
  private peakPendingBytes = 0;
  private latency = {count: 0, totalMs: 0, maxMs: 0};
  private suppressedInfoLogs = 0;
  private suppressedTimeoutLogs = 0;
  private lastInfoAt = Number.NEGATIVE_INFINITY;
  private lastWarningAt = Number.NEGATIVE_INFINITY;
  constructor(private readonly ports: OutputDiagnosticsPorts) {}

  /** Records a pause, resume or replacement transition. Example: recordBackpressure(event). */
  recordBackpressure(event: BackpressureObservation): void {
    this.pendingBytes = bounded(event.pendingBytes);
    this.peakPendingBytes = Math.max(this.peakPendingBytes, this.pendingBytes);
    const record = {
      uid: event.uid,
      transition: event.transition,
      producedBytes: bounded(event.producedBytes),
      acknowledgedBytes: bounded(event.acknowledgedBytes),
      pendingBytes: this.pendingBytes
    };
    if (event.transition === 'reapplied') {
      this.reapplies = increment(this.reapplies);
      if (this.ports.config.debugEnabled) this.ports.debug(record);
      return;
    }
    if (event.transition === 'paused') this.pauses = increment(this.pauses);
    else this.resumes = increment(this.resumes);
    const now = this.ports.now();
    if (now - this.lastInfoAt < OUTPUT_LOG_INTERVAL_MS) {
      this.suppressedInfoLogs = increment(this.suppressedInfoLogs);
      return;
    }
    this.lastInfoAt = now;
    this.ports.info(record);
  }

  /** Records restore outcomes even when detailed debugging is disabled.
   * Example: recordRestore(uid, {kind: 'timeout', token: 1, completed: 0, latencyMs: 2000}).
   */
  recordRestore(uid: string, event: RestoreObservation & OutputEventCounters): void {
    if (event.kind !== 'requested' && event.kind !== 'barrier') {
      this.outcomes[event.kind] = increment(this.outcomes[event.kind]);
    }
    if (event.latencyMs !== undefined) this.recordLatency(event.latencyMs);
    const record = {
      uid,
      kind: event.kind,
      token: event.token,
      target: event.target,
      completed: event.completed,
      latencyMs: event.latencyMs
    };
    if (event.kind === 'timeout') {
      this.warnTimeout(record);
      return;
    }
    if (this.ports.config.debugEnabled) {
      this.ports.debug({
        ...record,
        received: event.received === undefined ? undefined : bounded(event.received),
        sequence: bounded(event.sequence ?? 0),
        restoreCount: bounded(event.restoreCount ?? 0),
        revealCount: bounded(event.revealCount ?? 0),
        timeoutCount: bounded(event.timeoutCount ?? 0)
      });
    }
  }

  private recordLatency(value: number): void {
    const ms = bounded(value);
    this.latency.count = increment(this.latency.count);
    this.latency.totalMs = bounded(this.latency.totalMs + ms);
    this.latency.maxMs = Math.max(this.latency.maxMs, ms);
  }

  private warnTimeout(record: RestoreObservation & {uid: string}): void {
    const now = this.ports.now();
    if (now - this.lastWarningAt < OUTPUT_LOG_INTERVAL_MS) {
      this.suppressedTimeoutLogs = increment(this.suppressedTimeoutLogs);
      return;
    }
    this.lastWarningAt = now;
    this.ports.warn(record);
  }

  /** Returns aggregate copies with pending bytes sampled at transitions. Example: diagnostics.snapshot().pauses. */
  snapshot() {
    return {
      outcomes: {...this.outcomes},
      pauses: this.pauses,
      resumes: this.resumes,
      reapplies: this.reapplies,
      lastPendingBytes: this.pendingBytes,
      peakPendingBytes: this.peakPendingBytes,
      latency: {...this.latency},
      suppressedInfoLogs: this.suppressedInfoLogs,
      suppressedTimeoutLogs: this.suppressedTimeoutLogs
    };
  }
}

export type OutputDiagnosticsSnapshot = ReturnType<OutputDiagnostics['snapshot']>;
