/** @file Sample xterm parser state and render notifications independently of Electron delivery. */
import type {Frame} from './frames';

type Run = {frames: Frame[]; rate: number};

/** Example: measure({frames, rate:0}) submits one bounded sequence without a pacing timer. */
export async function measure({frames, rate}: Run) {
  const {term} = globalThis.__baudProbe;
  const renders: {stamp: string | null; time: number}[] = [];
  const submitted: number[] = [];
  const parsed: number[] = [];
  const start = performance.now();
  const elapsed = () => performance.now() - start;
  const line = (y: number) => term.buffer.active.getLine(y);
  const observer = term.onRender(() =>
    renders.push({stamp: line(3)?.translateToString(true) ?? null, time: elapsed()})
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
    return 'synchronizedOutputMode' in modes && modes.synchronizedOutputMode === true;
  }
  async function submit(frame: Frame) {
    if (rate > 0) {
      const delay = (frame.index * 1000) / rate - elapsed();
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (term.cols !== frame.cols) term.resize(frame.cols, 4);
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
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return {rate, submitted, parsed, renders, states};
  } finally {
    observer.dispose();
  }
}

export type RecapState = Awaited<ReturnType<typeof measure>>['states'][number];

/** Example: overflowing the last column must start a wrapped second row with '!'. */
export async function verifyWrap() {
  const {term} = globalThis.__baudProbe;
  await new Promise<void>((resolve) => term.write(`\x1B[2J\x1B[H${'x'.repeat(term.cols)}!`, resolve));
  const row = term.buffer.active.getLine(1);
  return row?.isWrapped === true && row.translateToString(true) === '!';
}
