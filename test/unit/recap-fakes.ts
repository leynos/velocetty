/** @file Share deterministic terminal responses and fake time between recap examples and properties. */
import type {Driver, TerminalPort} from '../replay/recap/measure';

export const identity = {
  actual: 'webgl',
  build: {
    packaged: true,
    artifact: {kind: 'app.asar', path: 'test', sha256: 'a'.repeat(64)},
    xterm: {generation: '6.0', capabilities: {hasInput: true, hasSynchronizedOutputMode: true}}
  }
} as const;

type Fault = 'ignore-sync' | 'stuck-sync' | 'wrap-during-paint' | 'wrap-disabled';

function cell(x: number, y: number) {
  const index = y * 3 + x;
  return {
    getChars: () => String.fromCodePoint(65 + index),
    getWidth: () => (x === 1 ? 2 : 1),
    isFgRGB: () => x === 0 || y === 1,
    isBgRGB: () => x === 1 || y === 1,
    getFgColor: () => 100 + index,
    getBgColor: () => 200 + index
  };
}

/** Example: fakeDriver('stuck-sync') leaves synchronization armed after the end chunk. */
export function fakeDriver(fault?: Fault) {
  let now = 0;
  let disposed = false;
  let index = -1;
  let notify: (() => void) | undefined;
  const writes: string[] = [];
  const sizes: number[][] = [];
  const delays: number[] = [];
  const modes = {wraparoundMode: true, synchronizedOutputMode: false};
  const active = {
    type: 'alternate',
    cursorX: 2,
    cursorY: 8,
    baseY: 0,
    getLine: (y: number) => ({
      isWrapped: y === index,
      getCell: (x: number) => cell(x, y),
      translateToString: () => String(index)
    })
  };
  const term: TerminalPort = {
    cols: 10,
    rows: 9,
    modes,
    buffer: {active},
    resize: (cols, rows) => {
      sizes.push([cols, rows]);
      term.cols = cols;
      term.rows = rows;
    },
    write: (chunk, done) => {
      writes.push(chunk);
      const opening = chunk.startsWith('\x1B[?2026h');
      if (opening) index++;
      modes.synchronizedOutputMode = opening ? fault !== 'ignore-sync' : fault === 'stuck-sync';
      modes.wraparoundMode = opening ? fault === 'wrap-during-paint' : fault !== 'wrap-disabled';
      Object.assign(active, {
        type: index === 0 ? 'alternate' : 'normal',
        baseY: index,
        cursorX: 2 - index,
        cursorY: index
      });
      now++;
      notify?.();
      done();
    },
    onRender: (listener) => {
      notify = listener;
      return {
        dispose: () => {
          disposed = true;
          notify = undefined;
        }
      };
    }
  };
  const driver: Driver = {
    term,
    now: () => now,
    sleep: async (ms) => {
      delays.push(ms);
      now += ms;
    },
    settle: async () => {}
  };
  return {driver, writes, sizes, delays, disposed: () => disposed};
}
