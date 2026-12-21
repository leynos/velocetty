/** @file Orders parsed terminal output and coordinates hidden-pane restoration. */
import {OutputParserProgress} from './output-parser-progress';
import {OutputPresentation, type OutputClock, type OutputReport, type RestoreScheduler} from './output-presentation';
import {OutputRestoreBarrier} from './output-restore-barrier';

export interface OutputTerminal {
  write(data: string, callback: () => void): void;
  refresh(start: number, end: number): void;
  readonly rows: number;
  onRender(listener: () => void): {dispose(): void};
}

const defaultScheduler: RestoreScheduler = (callback) => {
  const timer = setTimeout(callback, 2000);
  return () => clearTimeout(timer);
};

/** A privacy-safe event from output restoration. It contains no session or terminal content. */
export type TerminalOutputReport = Parameters<NonNullable<OutputReport>>[0] & {
  sequence: number;
  restoreCount: number;
  revealCount: number;
  timeoutCount: number;
};
export type TerminalOutputReporter = (event: TerminalOutputReport) => void;
export type TerminalOutputOptions = {report?: TerminalOutputReporter; now?: OutputClock};

/** Preserves parser order and hides a terminal until its restore barrier renders.
 * Example: construct a TerminalOutput, attach its xterm element, then write(data, acknowledge).
 */
export class TerminalOutput {
  private readonly progress = new OutputParserProgress();
  private readonly presentation: OutputPresentation;
  private readonly restoreBarrier: OutputRestoreBarrier;
  private readonly reporter?: TerminalOutputReporter;
  private sequence = 0;
  private restoreCount = 0;
  private revealCount = 0;
  private timeoutCount = 0;
  private queue: {data: string; done: (bytes: number) => void; bytes: number | null}[] = [];
  private closed = false;

  constructor(schedule: RestoreScheduler = defaultScheduler, options: TerminalOutputOptions = {}) {
    this.reporter = options.report;
    this.restoreBarrier = new OutputRestoreBarrier();
    const report: OutputReport = (event) => this.report(event);
    this.presentation = new OutputPresentation(
      this.restoreBarrier,
      schedule,
      options.now ?? performance.now.bind(performance),
      report
    );
  }

  /** Connects xterm and drains output written before mount. Example: attach(term, term.element). */
  attach(terminal: OutputTerminal, element: HTMLElement): void {
    if (this.closed) return;
    this.terminalReference = terminal;
    this.presentation.attach(terminal, element);
    const pending = this.queue;
    this.queue = [];
    for (const entry of pending) this.submit(terminal, entry);
    this.presentation.checkParserProgress(this.progress.completed);
  }

  /** Queues one ordered terminal write and acknowledges source bytes after parsing.
   * Example: write(data, acknowledge, sourceOffset) preserves the upstream byte offset.
   */
  write(data: string, acknowledge: (bytes: number) => void, sourceBytes?: number | null): void {
    if (this.closed) return;
    const bytes = sourceBytes === undefined ? this.recordReceivedBytes(data) : sourceBytes;
    const entry = {data, done: acknowledge, bytes};
    const terminal = this.getTerminal();
    if (terminal) this.submit(terminal, entry);
    else this.queue.push(entry);
  }

  /** Reserves UTF-8 bytes before plugin decoration. Example: recordReceivedBytes('é') returns 2. */
  recordReceivedBytes(data: string): number {
    return this.progress.recordReceivedBytes(utf8ByteLength(data));
  }

  private submit(terminal: OutputTerminal, entry: {data: string; done: (bytes: number) => void; bytes: number | null}) {
    terminal.write(entry.data, () => {
      if (this.closed) return;
      this.progress.complete(entry.bytes, entry.done);
      this.presentation.checkParserProgress(this.progress.completed);
    });
  }

  /** Applies a visibility change and requests a producer watermark on restore.
   * Example: updateVisibility(false, request) hides this terminal's paint surface.
   */
  updateVisibility(visible: boolean, request: (token: number) => void): void {
    if (this.closed) return;
    if (visible && !this.restoreBarrier.isVisible) this.restoreCount++;
    this.presentation.updateVisibility(visible, this.progress.received, this.progress.completed, request);
  }

  /** Accepts a main-process output fence. Example: barrier(token, producedBytes). */
  barrier(token: number, bytes: number): void {
    if (this.closed) return;
    this.presentation.acceptBarrier(token, bytes, this.progress.completed);
  }

  private report(event: Parameters<NonNullable<OutputReport>>[0]): void {
    if (event.kind === 'revealed') this.revealCount++;
    if (event.kind === 'timeout') this.timeoutCount++;
    this.sequence++;
    this.reporter?.({
      ...event,
      sequence: this.sequence,
      restoreCount: this.restoreCount,
      revealCount: this.revealCount,
      timeoutCount: this.timeoutCount
    });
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
    this.presentation.close();
    this.queue = [];
    this.terminalReference = undefined;
    const snapshot = this.restoreBarrier.snapshot();
    this.report({
      kind: 'closed',
      token: snapshot.token,
      target: snapshot.target,
      completed: this.progress.completed
    });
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
