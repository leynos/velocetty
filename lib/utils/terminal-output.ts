/** @file Ordered parser completion and bounded restore visibility for terminals. */
export interface OutputTerminal {
  write(data: string, callback: () => void): void;
  refresh(start: number, end: number): void;
  readonly rows: number;
  onRender(listener: () => void): {dispose(): void};
}

/** Keeps parsing active while withholding historical frames during restoration.
 * Example: attach a terminal, write output, then setVisible(true) after hiding.
 */
export class TerminalOutput {
  private closed = false;
  private terminal: OutputTerminal | undefined;
  private element: HTMLElement | undefined;
  private queue: {data: string; done: (bytes: number) => void; bytes: number | null}[] = [];
  private pendingAck: {bytes: number; done: (bytes: number) => void} | undefined;
  private ackScheduled = false;
  private received = 0;
  private completed = 0;
  private token = 0;
  private target: number | undefined;
  private visible = true;
  private waiting = false;
  private timer: (() => void) | undefined;
  private render: {dispose(): void} | undefined;

  constructor(
    private readonly schedule: (callback: () => void) => () => void = (callback) => {
      const timer = setTimeout(callback, 2000);
      return () => clearTimeout(timer);
    }
  ) {}

  /** Connects an xterm instance and drains startup output in order.
   * Example: attach(term, term.element) after mounting xterm.
   */
  attach(terminal: OutputTerminal, element: HTMLElement) {
    if (this.closed) return;
    this.terminal = terminal;
    this.element = element;
    element.style.opacity = this.visible && !this.waiting ? '' : '0';
    const queue = this.queue;
    this.queue = [];
    for (const entry of queue) this.submit(entry);
    this.checkTarget();
  }

  /** Queues bytes until parsing completes. Example: write(data, acknowledge).
   */
  write(data: string, done: (bytes: number) => void, sourceBytes?: number | null) {
    if (this.closed) return;
    const bytes = sourceBytes === undefined ? this.receive(data) : sourceBytes;
    const entry = {data, done, bytes};
    if (this.terminal) this.submit(entry);
    else this.queue.push(entry);
  }

  /** Reserves original transport bytes before plugin decoration.
   * Example: receive('é') returns the cumulative source byte offset.
   */
  receive(data: string): number {
    this.received += utf8ByteLength(data);
    return this.received;
  }

  private submit(entry: {data: string; done: (bytes: number) => void; bytes: number | null}) {
    this.terminal?.write(entry.data, () => {
      if (this.closed) return;
      if (entry.bytes !== null) {
        this.completed = entry.bytes;
        this.pendingAck = {bytes: entry.bytes, done: entry.done};
        if (!this.ackScheduled) {
          this.ackScheduled = true;
          // xterm may finish thousands of writes in one parser slice.
          // Only the latest cumulative offset needs to cross IPC.
          queueMicrotask(() => {
            this.ackScheduled = false;
            const acknowledgement = this.pendingAck;
            this.pendingAck = undefined;
            if (!this.closed && acknowledgement) acknowledgement.done(acknowledgement.bytes);
          });
        }
      }
      this.checkTarget();
    });
  }

  /** Changes painting eligibility and requests a fixed producer watermark.
   * Example: setVisible(!document.hidden, token => requestBarrier(token)).
   */
  setVisible(visible: boolean, request: (token: number) => void) {
    if (this.closed || visible === this.visible) return;
    this.visible = visible;
    this.cancelWait();
    if (this.element) this.element.style.opacity = '0';
    if (!visible) return;
    this.waiting = true;
    this.target = undefined;
    const token = ++this.token;
    // A disconnected main process or parser must never leave the pane hidden.
    this.timer = this.schedule(() => {
      this.terminal?.refresh(0, this.terminal.rows - 1);
      this.reveal();
    });
    request(token);
  }

  /** Accepts the main-process flush watermark. Example: barrier(token, bytes).
   */
  barrier(token: number, bytes: number) {
    if (!this.waiting || token !== this.token) return;
    this.target = bytes;
    this.checkTarget();
  }

  private checkTarget() {
    if (!this.waiting) return;
    if (!this.terminal || this.render) return;
    if (!this.hasReachedTarget()) return;
    this.render = this.terminal.onRender(() => this.reveal());
    this.terminal.refresh(0, this.terminal.rows - 1);
  }

  private hasReachedTarget(): boolean {
    return this.target !== undefined && this.completed >= this.target;
  }

  private cancelWait() {
    this.timer?.();
    this.timer = undefined;
    this.render?.dispose();
    this.render = undefined;
    this.waiting = false;
  }

  private reveal() {
    this.cancelWait();
    if (this.visible && this.element) this.element.style.opacity = '';
  }

  /** Removes DOM ownership during a pane remount. Example: detach(). */
  detach() {
    this.render?.dispose();
    this.render = undefined;
    this.terminal = undefined;
    this.element = undefined;
  }
  /** Cancels a closed session and its callbacks. Example: close(). */
  close() {
    this.closed = true;
    this.pendingAck = undefined;
    this.cancelWait();
    this.queue = [];
    this.detach();
  }
}

const outputs = new Map<string, TerminalOutput>();
/** Returns one ordered writer per session. Example: terminalOutput(uid).write(data, ack). */
export function terminalOutput(uid: string): TerminalOutput {
  let output = outputs.get(uid);
  if (!output) {
    output = new TerminalOutput();
    outputs.set(uid, output);
  }
  return output;
}
/** Releases closed session state. Example: closeTerminalOutput(uid). */
export function closeTerminalOutput(uid: string) {
  outputs.get(uid)?.close();
  outputs.delete(uid);
}

/** Looks up live state without creating it. Example: findTerminalOutput(uid)?.detach(). */
export function findTerminalOutput(uid: string): TerminalOutput | undefined {
  return outputs.get(uid);
}

/** Counts UTF-8 bytes without allocating an encoded copy.
 * Example: utf8ByteLength('é😀') returns 6.
 */
export function utf8ByteLength(data: string): number {
  let bytes = 0;
  for (const character of data) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) bytes++;
    else if (code < 0x8_00) bytes += 2;
    else bytes += character.length === 2 ? 4 : 3;
  }
  return bytes;
}

/** Validates parser acknowledgement metadata from plugin middleware.
 * Example: isOutputByteOffset(12) returns true, while NaN returns false.
 */
export const isOutputByteOffset = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
