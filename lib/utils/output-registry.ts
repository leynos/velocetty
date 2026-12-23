/** @file Renderer-owned session output handles with an explicit lifetime. */
import {isObject} from '@shared/types/guards';
import type {OutputSourceGroup} from './output-source-group';
import {TerminalOutput} from './terminal-output';

/** Owns output handles for one renderer.
 * Example: const outputs = new OutputRegistry(); outputs.ensureSession(uid).write(request).
 */
export class OutputRegistry {
  private readonly pluginWrites = new WeakMap<object, OutputSourceGroup>();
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
   * Example: outputs.reserveSourceBytes(uid, data) returns its cumulative offset.
   */
  reserveSourceBytes(uid: string, data: string): number {
    return this.ensureSession(uid).recordReceivedBytes(data);
  }
  /** Finds an existing handle. Example: outputs.lookup(uid)?.barrier(token, bytes). */
  lookup(uid: string): TerminalOutput | undefined {
    return this.outputs.get(uid);
  }
  /** Scopes source ownership to one final plugin forwarding call without changing its action.
   * Example: routePluginWrite(action, group, () => next(action)) removes ownership on return.
   */
  routePluginWrite<T>(action: unknown, group: OutputSourceGroup | undefined, forward: () => T): T {
    if (!isObject(action)) return forward();
    const previous = this.pluginWrites.get(action);
    if (group) this.pluginWrites.set(action, group);
    else this.pluginWrites.delete(action);
    try {
      return forward();
    } finally {
      if (previous) this.pluginWrites.set(action, previous);
      else this.pluginWrites.delete(action);
    }
  }
  /** Reads ownership only during a scoped final forwarding call.
   * Example: sourceGroupFor(action) is undefined after next returns.
   */
  sourceGroupFor(action: unknown): OutputSourceGroup | undefined {
    return isObject(action) ? this.pluginWrites.get(action) : undefined;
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
