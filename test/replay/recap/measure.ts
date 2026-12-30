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

type Screen = Pick<TerminalPort, 'buffer' | 'cols' | 'rows' | 'modes'>;
type Clock = Pick<Driver, 'now' | 'sleep'>;

/**
 * Playwright serializes a single function, so bind the same small operations
 * inside the renderer and in offline tests. For example, snapshot(term) needs
 * only the read interface and never sees the submission or resize commands.
 */
export function measurementTools() {
  const tools = {
    row(term: Screen, y: number) {
      const source = term.buffer.active.getLine(y);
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
    },

    snapshot(term: Screen) {
      const {baseY, cursorX, cursorY, type} = term.buffer.active;
      return {
        baseY,
        cursorX,
        cursorY,
        type,
        wrap: term.modes.wraparoundMode,
        rows: Array.from({length: term.rows}, (_, y) => tools.row(term, y))
      };
    },

    async pace({now, sleep}: Clock, index: number, rate: number) {
      if (rate === 0) return;
      const delay = (index * 1000) / rate - now();
      if (delay > 0) await sleep(delay);
    },

    async write(term: Pick<TerminalPort, 'write'>, now: Driver['now'], chunk: string) {
      const submitted = now();
      await new Promise<void>((resolve) => term.write(chunk, resolve));
      return {submitted, parsed: now()};
    },

    async submit(term: Pick<TerminalPort, 'write' | 'modes'>, now: Driver['now'], frame: Frame) {
      const start = await tools.write(term, now, frame.start);
      const wrapDuringPaint = term.modes.wraparoundMode;
      const synchronized = term.modes.synchronizedOutputMode === true;
      const end = await tools.write(term, now, frame.end);
      const released = term.modes.synchronizedOutputMode !== true;
      return {start, end, modes: {wrapDuringPaint, synchronized, released}};
    },

    observeRenders(term: Pick<TerminalPort, 'rows' | 'buffer' | 'onRender'>, now: Driver['now']) {
      const renders: {stamp: string | null; time: number}[] = [];
      const listener = term.onRender(() => {
        const row = term.buffer.active.getLine(term.rows - 1);
        renders.push({stamp: row?.translateToString(true) ?? null, time: now()});
      });
      return {renders, dispose: () => listener.dispose()};
    },

    async measure({frames, rate, driver}: Run) {
      const {term, sleep, settle} = driver;
      const origin = driver.now();
      const now = () => driver.now() - origin;
      const observer = tools.observeRenders(term, now);
      const submitted: number[] = [];
      const parsed: number[] = [];
      const states = [];
      try {
        for (const frame of frames) {
          if (rate > 0) await tools.pace({now, sleep}, frame.index, rate);
          if (term.cols !== frame.cols) term.resize(frame.cols, frame.lines.length);
          const {start, end, modes} = await tools.submit(term, now, frame);
          submitted.push(start.submitted, end.submitted);
          parsed.push(start.parsed, end.parsed);
          states.push({...modes, ...tools.snapshot(term)});
        }
        await settle();
        return {rate, submitted, parsed, renders: observer.renders, states};
      } finally {
        observer.dispose();
      }
    }
  };
  return tools;
}

/** Example: measure({frames,driver,rate:0}) replays one sequence without a pacing timer. */
export const {measure, snapshot, submit, observeRenders, pace} = measurementTools();
export type RecapState = Awaited<ReturnType<typeof measure>>['states'][number];
