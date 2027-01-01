/** @file Renderer-owned session output handles with an explicit lifetime. */
import {TerminalOutput} from './terminal-output';
import type {OffsetDecision} from '@shared/offset-policy';

/** Owns output handles for one renderer.
 * Example: const outputs = new OutputRegistry(); outputs.ensureSession(uid).write(request).
 */
export class OutputRegistry {
  private readonly outputs = new Map<string, TerminalOutput>();
  constructor(private readonly createOutput: (uid: string) => TerminalOutput = () => new TerminalOutput()) {}
  /** Creates a session handle when needed. Example: outputs.ensureSession(uid).attach(term, element). */
  ensureSession(uid: string): TerminalOutput {
    let output = this.outputs.get(uid);
    if (!output) {
      output = this.createOutput(uid);
      this.outputs.set(uid, output);
    }
    return output;
  }
  /** Reserves transport bytes once before plugins transform a source batch.
   * Example: outputs.reserveSourceBytes(uid, data) returns an accepted offset.
   */
  reserveSourceBytes(uid: string, data: string): OffsetDecision {
    const output = this.outputs.get(uid);
    if (!output) return {kind: 'refused', reason: 'closed', total: 0};
    return output.recordReceivedBytes(data);
  }
  /** Finds an existing handle. Example: outputs.lookup(uid)?.barrier(token, bytes). */
  lookup(uid: string): TerminalOutput | undefined {
    return this.outputs.get(uid);
  }
  /** Closes one session. Example: outputs.close(uid). */
  close(uid: string): void {
    this.outputs.get(uid)?.close();
    this.outputs.delete(uid);
  }
  /** Closes the renderer's handles. Example: outputs.closeAll() on teardown. */
  closeAll(): void {
    for (const uid of this.outputs.keys()) this.close(uid);
  }
}
