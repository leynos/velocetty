/** @file Bounded, content-free warnings for output forwarding faults. */
import {OutputLogWindow} from './output-log-window';
export type OutputWriteRejection = {category: 'invalid-output-offset' | 'plugin-output-failed'};
export type OutputWriteDiagnosticsPort = {rejectOutputOffset(): void; reportPluginFailure(): void};
type OutputWriteDiagnosticsPorts = {now(): number; warn(event: OutputWriteRejection): void};

/** Reports invalid metadata without retaining terminal data or plugin labels.
 * Example: diagnostics.rejectOutputOffset() warns at most once per second.
 */
export class OutputWriteDiagnostics implements OutputWriteDiagnosticsPort {
  private readonly pluginFailures = new OutputLogWindow();
  private readonly warnings = new OutputLogWindow();
  constructor(private readonly ports: OutputWriteDiagnosticsPorts) {}
  reportPluginFailure(): void {
    if (this.pluginFailures.admit(this.ports.now())) this.ports.warn({category: 'plugin-output-failed'});
  }
  rejectOutputOffset(): void {
    if (!this.warnings.admit(this.ports.now())) return;
    this.ports.warn({category: 'invalid-output-offset'});
  }
}
