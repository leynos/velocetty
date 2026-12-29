/** @file Sample xterm parser state and render notifications independently of Electron delivery. */
import type {Frame} from './frames';

type Cell = {
  getChars(): string;
  getWidth(): number;
  isFgRGB(): boolean;
  isBgRGB(): boolean;
  getFgColor(): number;
  getBgColor(): number;
};
type Line = {
  isWrapped: boolean;
  getCell: (x: number) => Cell | undefined;
  translateToString: (trim: boolean) => string;
};
export type TerminalPort = {
  cols: number;
  rows: number;
  buffer: {
    active: {baseY: number; cursorX: number; cursorY: number; type: string; getLine: (y: number) => Line | undefined};
  };
  modes: {wraparoundMode: boolean; synchronizedOutputMode?: boolean};
  write: (chunk: string, done: () => void) => void;
  resize: (cols: number, rows: number) => void;
  onRender: (listener: () => void) => {dispose: () => void};
};
export type Driver = {
  term: TerminalPort;
  now: () => number;
  sleep: (delay: number) => Promise<void>;
  settle: () => Promise<void>;
};
type Run = {frames: Frame[]; rate: number; driver: Driver};

/** Example: measure({frames, driver, rate:0}) submits one bounded sequence without a pacing timer. */
export async function measure({frames, rate, driver}: Run) {
  const {term, now, sleep, settle} = driver;
  const renders: {stamp: string | null; time: number}[] = [];
  const submitted: number[] = [];
  const parsed: number[] = [];
  const start = now();
  const elapsed = () => now() - start;
  const line = (y: number) => term.buffer.active.getLine(y);
  const observer = term.onRender(() =>
    renders.push({stamp: line(term.rows - 1)?.translateToString(true) ?? null, time: elapsed()})
  );

  function row(y: number) {
    const source = line(y);
    if (!source) throw new Error('Missing recap row');
    const cells = Array.from({length: term.cols}, (_, x) => {
      const cell = source.getCell(x);
      if (!cell) throw new Error('Missing recap cell');
      return {
        chars: cell.getChars(),
        width: cell.getWidth(),
        fg: cell.isFgRGB() ? cell.getFgColor() : null,
        bg: cell.isBgRGB() ? cell.getBgColor() : null
      };
    });
    return {cells, wrapped: source.isWrapped};
  }

  function snapshot() {
    const {baseY, cursorX, cursorY, type} = term.buffer.active;
    return {
      baseY,
      cursorX,
      cursorY,
      type,
      wrap: term.modes.wraparoundMode,
      rows: Array.from({length: term.rows}, (_, y) => row(y))
    };
  }

  async function write(chunk: string) {
    submitted.push(elapsed());
    await new Promise<void>((resolve) => term.write(chunk, resolve));
    parsed.push(elapsed());
  }

  function isSynchronized() {
    const modes = term.modes;
    return modes.synchronizedOutputMode === true;
  }
  async function submit(frame: Frame) {
    if (rate > 0) {
      const delay = (frame.index * 1000) / rate - elapsed();
      if (delay > 0) await sleep(delay);
    }
    if (term.cols !== frame.cols) term.resize(frame.cols, frame.lines.length);
    await write(frame.start);
    const wrapDuringPaint = term.modes.wraparoundMode;
    const synchronized = isSynchronized();
    await write(frame.end);
    return {
      wrapDuringPaint,
      synchronized,
      released: !isSynchronized(),
      ...snapshot()
    };
  }

  try {
    const states = [];
    for (const frame of frames) states.push(await submit(frame));
    await settle();
    return {rate, submitted, parsed, renders, states};
  } finally {
    observer.dispose();
  }
}

export type RecapState = Awaited<ReturnType<typeof measure>>['states'][number];

/** Clears the screen. Example: overflowing the last column must start a wrapped second row with '!'. */
export async function probeWrapRestore({term}: Driver) {
  await new Promise<void>((resolve) => term.write(`\x1B[2J\x1B[H${'x'.repeat(term.cols)}!`, resolve));
  const row = term.buffer.active.getLine(1);
  return row?.isWrapped === true && row.translateToString(true) === '!';
}
