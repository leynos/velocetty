/** @file Original 80 by 24 animation and intermediate cell checks for the cursor matrix. */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';

type ExpectedCell = {
  row: number;
  column: number;
  chars: string;
  foreground: {mode: 'default' | 'palette' | 'rgb'; color: number};
  background: {mode: 'default' | 'palette' | 'rgb'; color: number};
  bold: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strikethrough: boolean;
};

const attributeCombinationCell: ExpectedCell = {
  row: 0,
  column: 0,
  chars: 'V',
  foreground: {mode: 'rgb', color: 0x11_22_33},
  background: {mode: 'rgb', color: 526_602},
  bold: true,
  italic: true,
  underline: true,
  inverse: true,
  strikethrough: true
};

export const frames = [
  {name: 'start', bytes: '\x1BcA>B', rows: ['A>B']},
  {name: 'insert', bytes: '\r\x1B[C\x1B[2@', rows: ['A  >B']},
  {name: 'graphics', bytes: '\x1B(0qq\x1B(B', rows: ['A──>B']},
  {name: 'erase', bytes: '\x1B[K', rows: ['A──']},
  {name: 'origin', bytes: '\x1B[2;3r\x1B[?6hTOP\x1B[2;1HBOTTOM', rows: ['A──', 'TOP', 'BOTTOM']},
  {name: 'scroll', bytes: '\x1B[?4h\r\nEND', rows: ['A──', 'BOTTOM', 'END']},
  {name: 'wrap', bytes: '\x1B[?4l\x1B[?6l\x1B[r\x1B[2J\x1B[1;80HXZ', rows: [`${' '.repeat(79)}X`, 'Z']},
  {name: 'double-size', bytes: `\x1B[2J\x1B[H\x1B#6${'W'.repeat(41)}`, rows: ['W'.repeat(41)]},
  {name: 'double-height-top', bytes: '\x1B[2J\x1B[H\x1B#3TOP', rows: ['TOP']},
  {name: 'double-height-bottom', bytes: '\x1B[2;1H\x1B#4BOTTOM', rows: ['TOP', 'BOTTOM']},
  {
    name: 'attribute-combination',
    bytes: '\x1B[2J\x1B[H\x1B[1;3;4;7;9;38;2;17;34;51;48;2;8;9;10mV',
    rows: ['V'],
    cells: [attributeCombinationCell]
  }
];

/** Example: verifyFrames rejects an unchanged screen after erase even when the cursor stays still. */
export function verifyFrames(observed: unknown) {
  const expected = frames.map(({name, rows, cells}) => (cells ? {name, rows, cells} : {name, rows}));
  assert.deepEqual(observed, {'0': expected, '120': expected, '960': expected});
}

/** Example: replayFrames(page) captures the active buffer after each acknowledged frame. */
export async function replayFrames(page: Page) {
  const geometry = await page.evaluate(() => {
    const {cols, rows} = globalThis.__baudProbe.term;
    return {cols, rows};
  });
  assert.deepEqual(geometry, {cols: 80, rows: 24}, 'Expected 80 by 24');
  return page.evaluate(async (sequence) => {
    const {term} = globalThis.__baudProbe;
    const write = (bytes: Uint8Array) => new Promise<void>((resolve) => term.write(bytes, resolve));
    const capture = (expectedCells: readonly {row: number; column: number}[] = []) => {
      const buffer = term.buffer.active;
      const rows = Array.from({length: term.rows}, (_, index) =>
        buffer.getLine(buffer.baseY + index)?.translateToString(true)
      );
      while (rows.at(-1) === '') rows.pop();
      const cells = expectedCells.map(({row, column}) => {
        const cell = buffer.getLine(buffer.baseY + row)?.getCell(column);
        if (!cell) throw new Error(`Missing cell at row ${row}, column ${column}`);
        const colorMode = (foreground: boolean) => {
          if (foreground ? cell.isFgRGB() : cell.isBgRGB()) return 'rgb';
          const palette = foreground ? cell.isFgPalette() : cell.isBgPalette();
          return palette ? 'palette' : 'default';
        };
        return {
          row,
          column,
          chars: cell.getChars(),
          foreground: {
            mode: colorMode(true),
            color: cell.getFgColor()
          },
          background: {
            mode: colorMode(false),
            color: cell.getBgColor()
          },
          bold: cell.isBold() !== 0,
          italic: cell.isItalic() !== 0,
          underline: cell.isUnderline() !== 0,
          inverse: cell.isInverse() !== 0,
          strikethrough: cell.isStrikethrough() !== 0
        };
      });
      return expectedCells.length > 0 ? {rows, cells} : {rows};
    };
    async function play(rate: number) {
      const observations = [];
      for (const {name, bytes, cells: expectedCells} of sequence) {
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
        observations.push({name, ...capture(expectedCells)});
      }
      return observations;
    }
    const results = {'0': await play(0), '120': await play(120), '960': await play(960)};
    term.reset();
    return results;
  }, frames);
}
