/** @file Composes independent restore aggregates and logging adapters. */
import type {EnrichedTerminalOutputReport} from './output-reporter';
import {RestoreLogger, type RestoreLoggerPorts} from './restore-logger';
import {RestoreMetrics} from './restore-metrics';
export type {OutputDiagnosticsConfig, OutputDiagnosticsEnvironment} from '@shared/types/output-diagnostics';

/** Coordinates local metrics and bounded logs. Example: diagnostics.recordRestore(uid, event). */
export class RestoreDiagnostics {
  private readonly metrics = new RestoreMetrics();
  private readonly logger: RestoreLogger;
  constructor(ports: RestoreLoggerPorts) {
    this.logger = new RestoreLogger(ports);
  }
  recordRestore(uid: string, event: EnrichedTerminalOutputReport): void {
    this.metrics.record(event);
    this.logger.record(uid, event);
  }
  snapshot() {
    return {...this.metrics.snapshot(), suppressedTimeoutLogs: this.logger.suppressedTimeoutLogs};
  }
}
