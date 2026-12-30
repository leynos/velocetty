/**
 * @file Play the capability matrix's 80 by 24 animation through the mounted xterm writer.
 * capability-session.ts saves these intermediate rows, cell attributes and bell counts
 * before the separate PTY probe runs. verifyFrames compares every pacing mode.
 */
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
  blink: boolean;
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
  blink: false,
  inverse: true,
  strikethrough: true
};

const emphasisAttributes = [
  {bit: 1, code: 1},
  {bit: 2, code: 4},
  {bit: 4, code: 5},
  {bit: 8, code: 7}
] as const;

const blinkCombinations = Array.from({length: 16}, (_, mask) => {
  const char = String.fromCodePoint(65 + mask);
  const codes = emphasisAttributes.flatMap(({bit, code}) => ((mask & bit) === 0 ? [] : [code])).join(';');
  return {
    bytes: `\x1B[0m${codes ? `\x1B[${codes}m` : ''}${char}`,
    cell: {
      row: 0,
      column: mask,
      chars: char,
      foreground: {mode: 'default' as const, color: -1},
      background: {mode: 'default' as const, color: -1},
      bold: (mask & 1) !== 0,
      italic: false,
      underline: (mask & 2) !== 0,
      blink: (mask & 4) !== 0,
      inverse: (mask & 8) !== 0,
      strikethrough: false
    } satisfies ExpectedCell
  };
});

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
  },
  {
    name: 'blink-combinations',
    bytes: `\x1B[2J\x1B[H${blinkCombinations.map(({bytes}) => bytes).join('')}`,
    rows: ['ABCDEFGHIJKLMNOP'],
    cells: blinkCombinations.map(({cell}) => cell)
  },
  // Split ST across writes so that even the unpaced replay crosses a parser boundary.
  {name: 'device-string-open', bytes: '\x1B[0m\x1B[2J\x1B[HPRE\x1BPrEM1\x1B', rows: ['PRE']},
  {name: 'device-string-end', bytes: '\\POST', rows: ['PREPOST']},
  {
    name: 'bell-and-indicators',
    bytes: '\x1B[2J\x1B[HLEFT\x07\x1B[1q\x1B[2q\x1B[3q\x1B[4q\x07\x1B[1;2;3;4q\x1B[0q\x07RIGHT',
    rows: ['LEFTRIGHT'],
    bells: 3
  },
  {name: 'mode-boundaries', bytes: '\x1B[2J\x1B[H\x1B<\x1B>\x1B(0q\x0F\x1B(BEND', rows: ['─END']},
  // The marker after each CUU must keep its column and land on the requested row.
  {name: 'cursor-up-default', bytes: '\x1B[2J\x1B[4;3HX\x1B[AY', rows: ['', '', '   Y', '  X']},
  {name: 'cursor-up-explicit', bytes: '\x1B[2J\x1B[4;3HX\x1B[2AY', rows: ['', '   Y', '', '  X']},
  {
    name: 'erase-below-seed',
    bytes: '\x1B[2J\x1B[HABOVE\x1B[2;1HKEEPold\x1B[3;1HBELOW',
    rows: ['ABOVE', 'KEEPold', 'BELOW']
  },
  // A trailing marker checks that default ED erased from the cursor without moving it.
  {name: 'erase-below', bytes: '\x1B[2;5H\x1B[J!', rows: ['ABOVE', 'KEEP!']},
  {name: 'standalone-terminator', bytes: '\x1B[2J\x1B[HIN\x1B\\OUT', rows: ['INOUT']},
  {name: 'device-string-zero', bytes: '\x1B[2J\x1B[HA\x1BPrEM0\x1B\\B', rows: ['AB']}
];

type BrowserCellPosition = Pick<ExpectedCell, 'row' | 'column'>;
type CapturedFrame = {
  rows: (string | undefined)[];
  cells?: ExpectedCell[];
};
type CapturedObservation = {name: string; bells?: number} & CapturedFrame;

function readTerminalGeometry() {
  const {cols, rows} = globalThis.__baudProbe.term;
  return {cols, rows};
}

// Use the real renderer timer because the probe measures paced writes in Electron.
async function writeFrameAtPace({bytes, rate}: {bytes: string; rate: number}) {
  const {term} = globalThis.__baudProbe;
  const data = new TextEncoder().encode(bytes);
  let bells = 0;
  const subscription = term.onBell(() => {
    bells += 1;
  });
  try {
    const start = performance.now();
    const step = rate ? Math.ceil(rate / 60) : data.length;
    for (let index = 0; index < data.length; index += step) {
      const end = Math.min(index + step, data.length);
      if (rate) {
        const delay = start + (end * 1000) / rate - performance.now();
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
      }
      await new Promise<void>((resolve) => term.write(data.subarray(index, end), resolve));
    }
    return bells;
  } finally {
    subscription.dispose();
  }
}

function captureTerminalRows(): (string | undefined)[] {
  const {term} = globalThis.__baudProbe;
  const buffer = term.buffer.active;
  const rows = Array.from({length: term.rows}, (_, index) =>
    buffer.getLine(buffer.baseY + index)?.translateToString(true)
  );
  while (rows.at(-1) === '') rows.pop();
  return rows;
}

function captureTerminalCells(expectedCells: readonly BrowserCellPosition[]): ExpectedCell[] {
  const {term} = globalThis.__baudProbe;
  const buffer = term.buffer.active;
  return expectedCells.map(({row, column}) => {
    const cell = buffer.getLine(buffer.baseY + row)?.getCell(column);
    if (!cell) throw new Error(`Missing cell at row ${row}, column ${column}`);
    let foregroundMode: ExpectedCell['foreground']['mode'] = 'default';
    if (cell.isFgPalette()) foregroundMode = 'palette';
    if (cell.isFgRGB()) foregroundMode = 'rgb';
    let backgroundMode: ExpectedCell['background']['mode'] = 'default';
    if (cell.isBgPalette()) backgroundMode = 'palette';
    if (cell.isBgRGB()) backgroundMode = 'rgb';
    return {
      row,
      column,
      chars: cell.getChars(),
      foreground: {mode: foregroundMode, color: cell.getFgColor()},
      background: {mode: backgroundMode, color: cell.getBgColor()},
      bold: cell.isBold() !== 0,
      italic: cell.isItalic() !== 0,
      underline: cell.isUnderline() !== 0,
      blink: cell.isBlink() !== 0,
      inverse: cell.isInverse() !== 0,
      strikethrough: cell.isStrikethrough() !== 0
    };
  });
}

function resetTerminal() {
  globalThis.__baudProbe.term.reset();
}

/** Example: verifyFrames rejects an unchanged screen after erase even when the cursor stays still. */
export function verifyFrames(observed: unknown) {
  const expected = frames.map(({bytes: _bytes, ...observation}) => observation);
  assert.deepEqual(observed, {'0': expected, '120': expected, '960': expected});
}

/** Example: writeFramesAndCapture(page) writes each frame, observes the buffer and resets the terminal on exit. */
export async function writeFramesAndCapture(page: Page) {
  const geometry = await page.evaluate(readTerminalGeometry);
  assert.deepEqual(geometry, {cols: 80, rows: 24}, 'Expected 80 by 24');
  const results: Record<string, CapturedObservation[]> = {};
  try {
    for (const rate of [0, 120, 960]) {
      const observations: CapturedObservation[] = [];
      for (const {name, bytes, cells, bells} of frames) {
        const observedBells = await page.evaluate(writeFrameAtPace, {bytes, rate});
        const rows = await page.evaluate(captureTerminalRows);
        const positions = cells?.map(({row, column}) => ({row, column})) ?? [];
        const observation: CapturedObservation = {name, rows};
        if (bells !== undefined || observedBells > 0) observation.bells = observedBells;
        if (positions.length > 0) observation.cells = await page.evaluate(captureTerminalCells, positions);
        observations.push(observation);
      }
      results[String(rate)] = observations;
    }
    return results;
  } finally {
    await page.evaluate(resetTerminal);
  }
}
