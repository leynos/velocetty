/** @file Bounded, content-free warnings for rejected parser acknowledgement offsets. */
export type OutputWriteRejection = {category: 'invalid-output-offset'};
export type OutputWriteDiagnosticsPort = {rejectOutputOffset(): void};
type OutputWriteDiagnosticsPorts = {now(): number; warn(event: OutputWriteRejection): void};

/** Reports invalid metadata without retaining terminal data or plugin labels.
 * Example: diagnostics.rejectOutputOffset() warns at most once per second.
 */
export class OutputWriteDiagnostics implements OutputWriteDiagnosticsPort {
  private lastWarningAt = Number.NEGATIVE_INFINITY;
  constructor(private readonly ports: OutputWriteDiagnosticsPorts) {}
  rejectOutputOffset(): void {
    const now = this.ports.now();
    if (now - this.lastWarningAt < 1000) return;
    this.lastWarningAt = now;
    this.ports.warn({category: 'invalid-output-offset'});
  }
}
