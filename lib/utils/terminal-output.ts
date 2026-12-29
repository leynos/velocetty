/** @file Owns one session’s ordered output lifetime across terminal mounts. */
import {acceptsCompletion} from '@shared/offset-admission';
import type {OffsetDecision} from '@shared/offset-policy';
import {utf8ByteLength} from '@shared/utf8-byte-length';
import {isOutputByteOffset} from './output-byte-offset';
import {OutputSourceQueue, type OutputSourceGroup} from './output-source-group';
import {createOutputSurface} from './output-surface';
import {
  OutputParserProgress,
  type OutputAcknowledgementScheduler,
  type OutputParserInitialOffsets
} from './output-parser-progress';
import {OutputPresentation, type OutputClock, type OutputReport, type RestoreScheduler} from './output-presentation';
import {OutputRestoreBarrier, RESTORE_TIMEOUT_MS, type RestoreReportEvent} from './output-restore-barrier';
import {PreAttachOutputQueue, type PendingTerminalWrite} from './preattach-output-queue';
export type {RestoreReportEvent as TerminalOutputReport} from './output-restore-barrier';

export type TerminalWriteRequest = {
  readonly data: string;
  readonly acknowledge: (bytes: number) => void;
  readonly source: {kind: 'offset'; bytes: number | null} | {kind: 'group'; group: OutputSourceGroup};
};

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

export type TerminalWriteResult = {readonly kind: 'accepted' | 'closed' | 'stale-group'};

export type TerminalOutputReporter = NonNullable<OutputReport>;
export type TerminalOutputOptions = {
  report?: TerminalOutputReporter;
  now?: OutputClock;
  scheduleAcknowledgement?: OutputAcknowledgementScheduler;
  initialOffsets?: OutputParserInitialOffsets;
};

/** Preserves parser order and hides a terminal until its restore barrier renders.
 * TerminalOutput owns the external reporter and forwards presentation transitions.
 * Example: construct a TerminalOutput, attach its xterm element, then write(request).
 */
export class TerminalOutput {
  private readonly progress: OutputParserProgress;
  private readonly presentation: OutputPresentation;
  private readonly sourceGroups: OutputSourceQueue;
  private readonly restoreBarrier: OutputRestoreBarrier;
  private readonly reporter?: TerminalOutputReporter;
  private readonly now: OutputClock;
  private readonly unattachedWrites = new PreAttachOutputQueue();
  private closed = false;

  constructor(schedule: RestoreScheduler = defaultRestoreScheduler, options: TerminalOutputOptions = {}) {
    this.progress = new OutputParserProgress(options.scheduleAcknowledgement, options.initialOffsets);
    this.sourceGroups = new OutputSourceQueue(
      ({bytes, acknowledge}) => this.completeSource(bytes, acknowledge),
      options.scheduleAcknowledgement
    );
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
    this.presentation.attach(createOutputSurface(terminal, element));
    for (const entry of this.unattachedWrites.drain()) this.submit(terminal, entry);
    this.presentation.armFreshRender(this.progress.completed);
  }

  /** Queues one ordered terminal write and acknowledges source bytes after parsing.
   * Example: write({data, acknowledge, source: {kind: 'offset', bytes: 42}}).
   */
  write({data, acknowledge, source}: TerminalWriteRequest): TerminalWriteResult {
    if (this.closed) return {kind: 'closed'};
    let entry: PendingTerminalWrite;
    if (source.kind === 'group') {
      if (!this.sourceGroups.owns(source.group)) return {kind: 'stale-group'};
      // A retained plugin continuation can outlive its credit, even in a live session.
      const onParsed = source.group.addWrite(acknowledge);
      if (!onParsed) return {kind: 'stale-group'};
      entry = {data, done: acknowledge, bytes: null, onParsed};
    } else {
      entry = {data, done: acknowledge, bytes: source.bytes};
    }
    const terminal = this.getTerminal();
    if (terminal) this.submit(terminal, entry);
    else this.unattachedWrites.enqueue(entry);
    return {kind: 'accepted'};
  }

  /** Registers a source invocation before plugins can defer or split its writes.
   * Example: beginSourceOutput(reservedOffset) keeps later invocations from bypassing it.
   */
  beginSourceOutput(bytes: number): OutputSourceGroup | undefined {
    if (this.closed) return;
    if (!isOutputByteOffset(bytes)) return;
    if (!acceptsCompletion(this.progress.completed, this.progress.received, bytes)) return;
    if (bytes <= this.progress.completed) return;
    return this.sourceGroups.begin(bytes);
  }

  /** Reserves UTF-8 bytes before plugin decoration. Example: 'é' accepts total 2. */
  recordReceivedBytes(data: string): OffsetDecision {
    return this.progress.recordReceivedBytes(utf8ByteLength(data));
  }

  private submit(terminal: OutputTerminal, entry: PendingTerminalWrite): void {
    terminal.write(entry.data, () => {
      if (this.closed) return;
      if (entry.onParsed) entry.onParsed();
      else this.completeSource(entry.bytes, entry.done);
    });
  }

  private completeSource(bytes: number | null, acknowledge: (bytes: number) => void): void {
    if (this.closed) return;
    this.progress.complete(bytes, acknowledge);
    this.presentation.armFreshRender(this.progress.completed);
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
    this.sourceGroups.close();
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
