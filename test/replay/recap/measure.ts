/** @file Distinguish parser callbacks from actual renderer notifications in the recap fixture. */
import type {Frame} from './frames';

type Run = {frames: Frame[]; rate: number};

/** Example: measure({frames, rate:0}) submits one bounded sequence without a pacing timer. */
export async function measure({frames, rate}: Run) {
  const {term} = globalThis.__baudProbe;
  term.reset();
  const resize = term.resize.bind(term);
  term.resize = () => {};
  const write = (chunk: string) => new Promise<void>((resolve) => term.write(chunk, resolve));
  await write('\x1B[?1049h');
  const line = (y: number) => term.buffer.active.getLine(y)?.translateToString(true);
  const renders: {stamp: string | undefined; time: number}[] = [];
  const parsed: number[] = [];
  const start = performance.now();
  const observer = term.onRender(() => renders.push({stamp: line(3), time: performance.now() - start}));
  function checkColours(frame: Frame) {
    const buffer = term.buffer.active;
    const cell = buffer.getLine(0)?.getCell(0);
    if (cell?.getFgColor() !== frame.ink * 65_536 + 99 * 256 + 71) throw new Error('Foreground mismatch');
    if (cell.getBgColor() !== 3 * 65_536 + 10 * 256 + 24) throw new Error('Background mismatch');
  }
  function check(frame: Frame) {
    checkColours(frame);
    const {baseY, cursorX, cursorY} = term.buffer.active;
    if (baseY !== 0) throw new Error('Scrolled at frame ' + frame.index);
    if (cursorX !== 2 || cursorY !== 3) throw new Error('Cursor mismatch at frame ' + frame.index);
    if (!frame.lines.every((text, y) => line(y) === text)) throw new Error('Cell mismatch at ' + frame.index);
  }
  async function submit(frame: Frame) {
    if (rate) {
      const delay = start + (frame.index * 1000) / rate - performance.now();
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (term.cols !== frame.cols || term.rows !== 4) resize(frame.cols, 4);
    await write(frame.start);
    await write(frame.end);
    parsed.push(performance.now() - start);
    check(frame);
  }
  try {
    for (const frame of frames) await submit(frame);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const final = [0, 1, 2, 3].map((y) => line(y));
    observer.dispose();
    await write('\x1B[2J\x1B[H' + 'x'.repeat(term.cols) + '!');
    if (line(1) !== '!') throw new Error('Wrap not restored');
    return {rate, writes: frames.length * 2, parsed, renders, final};
  } finally {
    observer.dispose();
    term.resize = resize;
    await write('\x1B[?1049l');
  }
}
