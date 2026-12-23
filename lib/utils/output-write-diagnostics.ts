/** @file Bounded, content-free warnings for rejected parser acknowledgement offsets. */
import {OutputLogWindow} from './output-log-window';
export type OutputWriteRejection = {category: 'invalid-output-offset'};
export type OutputWriteDiagnosticsPort = {rejectOutputOffset(): void};
type OutputWriteDiagnosticsPorts = {now(): number; warn(event: OutputWriteRejection): void};

/** Reports invalid metadata without retaining terminal data or plugin labels.
 * Example: diagnostics.rejectOutputOffset() warns at most once per second.
 */
export class OutputWriteDiagnostics implements OutputWriteDiagnosticsPort {
  private readonly warnings = new OutputLogWindow();
  constructor(private readonly ports: OutputWriteDiagnosticsPorts) {}
  rejectOutputOffset(): void {
    if (!this.warnings.admit(this.ports.now())) return;
    this.ports.warn({category: 'invalid-output-offset'});
  }
}
