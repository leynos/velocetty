/** @file Orders parsed terminal output and coordinates hidden-pane restoration. */
import {OutputParserProgress, type OutputAcknowledgementScheduler} from './output-parser-progress';
import {OutputPresentation, type OutputClock, type OutputReport, type RestoreScheduler} from './output-presentation';
import {OutputRestoreBarrier, RESTORE_TIMEOUT_MS, type RestoreReportEvent} from './output-restore-barrier';
import {PreAttachOutputQueue, type PendingTerminalWrite} from './preattach-output-queue';
export type {RestoreReportEvent as TerminalOutputReport} from './output-restore-barrier';

export interface OutputTerminal {
  write(data: string, callback: () => void): void;
  refresh(start: number, end: number): void;
  readonly rows: number;
  onRender(listener: () => void): {dispose(): void};
}

export const defaultRestoreScheduler: RestoreScheduler = (callback) => {
  const timer = setTimeout(callback, RESTORE_TIMEOUT_MS);
  return () => clearTimeout(timer);
};

export type TerminalOutputReporter = NonNullable<OutputReport>;
export type TerminalOutputOptions = {
  report?: TerminalOutputReporter;
  now?: OutputClock;
  scheduleAcknowledgement?: OutputAcknowledgementScheduler;
};

/** Preserves parser order and hides a terminal until its restore barrier renders.
 * TerminalOutput owns the external reporter and forwards presentation transitions.
 * Example: construct a TerminalOutput, attach its xterm element, then write(data, acknowledge, sourceBytes).
 */
export class TerminalOutput {
  private readonly progress: OutputParserProgress;
  private readonly presentation: OutputPresentation;
  private readonly restoreBarrier: OutputRestoreBarrier;
  private readonly reporter?: TerminalOutputReporter;
  private readonly now: OutputClock;
  private readonly unattachedWrites = new PreAttachOutputQueue();
  private closed = false;

  constructor(schedule: RestoreScheduler = defaultRestoreScheduler, options: TerminalOutputOptions = {}) {
    this.progress = new OutputParserProgress(options.scheduleAcknowledgement);
    this.reporter = options.report;
    this.now = options.now ?? performance.now.bind(performance);
    this.restoreBarrier = new OutputRestoreBarrier();
    this.presentation = new OutputPresentation(this.restoreBarrier, schedule, this.now, (event) =>
      this.onRestoreEvent(event)
    );
  }

  /** Connects xterm and drains output written before mount. Example: attach(term, term.element). */
  attach(terminal: OutputTerminal, element: HTMLElement): void {
    if (this.closed) return;
    this.terminalReference = terminal;
    this.presentation.attach(terminal, element);
    for (const entry of this.unattachedWrites.drain()) this.submit(terminal, entry);
    this.presentation.armFreshRender(this.progress.completed);
  }

  /** Queues one ordered terminal write and acknowledges source bytes after parsing.
   * Example: write(data, acknowledge, sourceOffset) preserves the upstream byte offset.
   */
  write(data: string, acknowledge: (bytes: number) => void, sourceBytes: number | null): void {
    if (this.closed) return;
    const entry = {data, done: acknowledge, bytes: sourceBytes};
    const terminal = this.getTerminal();
    if (terminal) this.submit(terminal, entry);
    else this.unattachedWrites.enqueue(entry);
  }

  /** Reserves UTF-8 bytes before plugin decoration. Example: recordReceivedBytes('é') returns 2. */
  recordReceivedBytes(data: string): number {
    return this.progress.recordReceivedBytes(utf8ByteLength(data));
  }

  private submit(terminal: OutputTerminal, entry: PendingTerminalWrite): void {
    terminal.write(entry.data, () => {
      if (this.closed) return;
      this.progress.complete(entry.bytes, entry.done);
      this.presentation.armFreshRender(this.progress.completed);
    });
  }

  /** Applies a visibility change and requests a producer watermark on restore.
   * Example: updateVisibility(false, request) hides this terminal's paint surface.
   */
  updateVisibility(visible: boolean, request: (token: number) => void): void {
    if (this.closed) return;
    this.presentation.updateVisibility(visible, this.progress.received, this.progress.completed, request);
  }

  /** Accepts a main-process output fence. Example: barrier(token, producedBytes). */
  barrier(token: number, bytes: number): void {
    if (this.closed) return;
    this.presentation.acceptBarrier(token, bytes, this.progress.completed);
  }

  /** Detaches DOM ownership while retaining parser state for cached xterm remounts. */
  detach(): void {
    this.presentation.detach();
  }

  /** Cancels pending callbacks and reports closed state. Example: close(). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.progress.close();
    const snapshot = this.restoreBarrier.finish();
    this.presentation.close();
    this.unattachedWrites.clear();
    this.terminalReference = undefined;
    if (snapshot) {
      this.onRestoreEvent({
        kind: 'closed',
        token: snapshot.token,
        target: snapshot.target,
        completed: this.progress.completed,
        latencyMs: Math.max(0, this.now() - snapshot.startedAt)
      });
    }
  }

  private onRestoreEvent(event: RestoreReportEvent): void {
    this.reporter?.(event);
  }

  private getTerminal(): OutputTerminal | undefined {
    return this.terminalReference;
  }

  private terminalReference: OutputTerminal | undefined;
}

/** Counts UTF-8 bytes without allocating an encoded copy.
 * Example: utf8ByteLength('é😀') returns 6.
 */
export function utf8ByteLength(data: string): number {
  let bytes = 0;
  for (const character of data) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) bytes++;
    else if (code < 2048) bytes += 2;
    else bytes += character.length === 2 ? 4 : 3;
  }
  return bytes;
}

/** Validates parser acknowledgement metadata from plugin middleware.
 * Example: isOutputByteOffset(12) returns true, while NaN returns false.
 */
export const isOutputByteOffset = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
