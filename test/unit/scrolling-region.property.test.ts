/** @file Compare generated DECSTBM operations against xterm and an independent row model. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import type {Terminal} from 'xterm';
import {geometry, compareFrame, stressSeed} from '../replay/scrolling-region/oracle';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {setupHappyDom} from '../testUtils/happy-dom';

const csi = '\x1B[';
const commands = {
  index: '\x1BD',
  reverse: '\x1BM',
  insert: `${csi}L`,
  delete: `${csi}M`,
  up: `${csi}S`,
  down: `${csi}T`,
  origin: `${csi}?6h`,
  absolute: `${csi}?6l`
} as const;
type Action = keyof typeof commands;
const regions = fc
  .integer({min: 0, max: geometry.rows - 2})
  .chain((top) => fc.record({top: fc.constant(top), bottom: fc.integer({min: top + 1, max: geometry.rows - 1})}));
const actions = fc.array(
  fc.constantFrom<Action>('index', 'reverse', 'insert', 'delete', 'up', 'down', 'origin', 'absolute'),
  {minLength: 1, maxLength: 12}
);
const write = (term: Terminal, bytes: string) => new Promise<void>((resolve) => term.write(bytes, resolve));

function visibleRows(term: Terminal) {
  const buffer = term.buffer.active;
  return Array.from({length: geometry.rows}, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '');
}

type Model = {rows: string[]; origin: boolean; storedRows: string[]; top: number; bottom: number};

function advance(model: Model, action: Action) {
  const {top, bottom, rows} = model;
  if (action === 'origin' || action === 'absolute') {
    model.origin = action === 'origin';
    return {row: model.origin ? top : 0, move: ''};
  }
  const row = action === 'index' ? bottom : top;
  const move = `${csi + (row + 1 - (model.origin ? top : 0))};1H`;
  if (action === 'index' && top === 0) model.storedRows.push(rows[0]);
  shiftRows(rows, top, bottom, ['index', 'up', 'delete'].includes(action));
  return {move, row};
}

function shiftRows(rows: string[], top: number, bottom: number, up: boolean) {
  rows.splice(up ? top : bottom, 1);
  rows.splice(up ? bottom : top, 0, '');
}

async function exercise(term: Terminal, {top, bottom}: {top: number; bottom: number}, sequence: Action[]) {
  term.reset();
  const rows = Array.from({length: geometry.rows}, (_, i) => `R${i}`);
  const guardRows = rows.map((_, i) => i).filter((i) => i < top || i > bottom);
  const labels = rows.map((text, i) => `${csi + (i + 1)};1H${text}`).join('');
  await write(term, `${labels + csi + (top + 1)};${bottom + 1}r`);
  const model: Model = {origin: false, storedRows: [], rows, top, bottom};
  for (const action of sequence) {
    const before = visibleRows(term);
    const {move, row} = advance(model, action);
    await write(term, move + commands[action]);
    const buffer = term.buffer.active;
    const actual = visibleRows(term);
    for (const guard of guardRows) expect(actual[guard]).toBe(before[guard]);
    expect(
      compareFrame(
        {
          id: action,
          rows,
          cursor: [0, row],
          scrollback: model.storedRows.length,
          storedRows: model.storedRows,
          guardRows,
          redBoldRow: null
        },
        {
          rows: actual,
          cursor: [buffer.cursorX, buffer.cursorY],
          scrollback: buffer.baseY,
          storedRows: Array.from({length: buffer.baseY}, (_, i) => buffer.getLine(i)?.translateToString(true) ?? ''),
          redBoldRow: null
        }
      )
    ).toEqual([]);
  }
}

test('scrolling preserves every guard after each operation (seed 9600, default 200 runs)', async () => {
  const cleanup = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});
  try {
    const {Terminal} = await import('xterm');
    const term = new Terminal({cols: geometry.columns, rows: geometry.rows, allowProposedApi: true});
    try {
      await fc.assert(
        fc.asyncProperty(regions, actions, (region, sequence) => exercise(term, region, sequence)),
        {seed: stressSeed, numRuns: fastCheckRunCount()}
      );
    } finally {
      term.dispose();
    }
  } finally {
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanup();
  }
}, 60_000);
