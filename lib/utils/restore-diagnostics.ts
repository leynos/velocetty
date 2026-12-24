/** @file Composes independent restore aggregates and logging adapters. */
import {OutputLogWindow} from './output-log-window';
import type {EnrichedTerminalOutputReport} from './output-reporter';
import {RestoreLogger, type RestoreLoggerPorts} from './restore-logger';
import {RestoreMetrics} from './restore-metrics';
export type {OutputDiagnosticsConfig, OutputDiagnosticsEnvironment} from '@shared/types/output-diagnostics';

/** Coordinates local metrics and bounded logs. Example: diagnostics.recordRestore(uid, event). */
export class RestoreDiagnostics {
  private readonly metrics = new RestoreMetrics();
  private readonly logger: RestoreLogger;
  private readonly summaries = new OutputLogWindow();
  constructor(private readonly ports: RestoreLoggerPorts) {
    this.logger = new RestoreLogger(ports);
  }
  recordRestore(uid: string, event: EnrichedTerminalOutputReport): void {
    this.metrics.record(event);
    this.logger.record(uid, event);
    if (event.kind !== 'requested' && event.kind !== 'barrier') this.publishSummary();
  }
  // This interval applies to restore outcomes only. Sharing the main process
  // logger would couple the renderer to PTY-specific warning categories.
  private publishSummary(): void {
    if (!this.ports.config.debugEnabled) return;
    if (!this.summaries.admit(this.ports.now())) return;
    this.ports.debug({kind: 'summary', ...this.snapshot()});
  }
  snapshot() {
    return {...this.metrics.snapshot(), suppressedTimeoutLogs: this.logger.suppressedTimeoutLogs};
  }
}
