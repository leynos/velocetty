/** @file Original 80 by 24 animation and intermediate cell checks for the cursor matrix. */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';

export const frames = [
  {name: 'start', bytes: '\x1BcA>B', rows: ['A>B']},
  {name: 'insert', bytes: '\r\x1B[C\x1B[2@', rows: ['A  >B']},
  {name: 'graphics', bytes: '\x1B(0qq\x1B(B', rows: ['A──>B']},
  {name: 'erase', bytes: '\x1B[K', rows: ['A──']},
  {name: 'origin', bytes: '\x1B[2;3r\x1B[?6hTOP\x1B[2;1HBOTTOM', rows: ['A──', 'TOP', 'BOTTOM']},
  {name: 'scroll', bytes: '\x1B[?4h\r\nEND', rows: ['A──', 'BOTTOM', 'END']},
  {name: 'wrap', bytes: '\x1B[?4l\x1B[?6l\x1B[r\x1B[2J\x1B[1;80HXZ', rows: [`${' '.repeat(79)}X`, 'Z']},
  {name: 'double-size', bytes: `\x1B[2J\x1B[H\x1B#6${'W'.repeat(41)}`, rows: ['W'.repeat(41)]}
];

/** Example: verifyFrames rejects an unchanged screen after erase even when the cursor stays still. */
export function verifyFrames(observed: unknown) {
  const expected = frames.map(({name, rows}) => ({name, rows}));
  assert.deepEqual(observed, {'0': expected, '120': expected, '960': expected});
}

/** Example: replayFrames(page) captures the active buffer after each acknowledged frame. */
export function replayFrames(page: Page) {
  return page.evaluate(async (sequence) => {
    const {term} = globalThis.__baudProbe;
    if (term.cols !== 80 || term.rows !== 24) throw new Error('Expected 80 by 24');
    const write = (bytes: Uint8Array) => new Promise<void>((resolve) => term.write(bytes, resolve));
    const capture = () => {
      const buffer = term.buffer.active;
      const rows = Array.from({length: term.rows}, (_, index) =>
        buffer.getLine(buffer.baseY + index)?.translateToString(true)
      );
      while (rows.at(-1) === '') rows.pop();
      return rows;
    };
    async function play(rate: number) {
      const observations = [];
      for (const {name, bytes} of sequence) {
        const data = new TextEncoder().encode(bytes);
        const start = performance.now();
        // Batch on a 60 Hz clock to avoid the browser's nested timer clamp.
        const step = rate ? Math.ceil(rate / 60) : data.length;
        for (let i = 0; i < data.length; i += step) {
          const end = Math.min(i + step, data.length);
          if (rate)
            await new Promise((resolve) => setTimeout(resolve, start + (end * 1000) / rate - performance.now()));
          await write(data.subarray(i, end));
        }
        observations.push({name, rows: capture()});
      }
      return observations;
    }
    const results = {'0': await play(0), '120': await play(120), '960': await play(960)};
    term.reset();
    return results;
  }, frames);
}
