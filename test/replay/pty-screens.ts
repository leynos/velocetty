/**
 * @file Read the mounted PTY grid between a cursor report and the next reset.
 * capability-session.ts supplies the file handshake with cursor.py. An acknowledgement
 * releases the next frame only after the current buffer has been read successfully.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import baseline from './cursor-5.3.json';

type Grid = {
  cols: number;
  rows: number;
  buffer: {
    active: {
      baseY: number;
      getLine: (
        y: number
      ) =>
        | {isWrapped: boolean; getCell: (x: number) => {getChars: () => string; getWidth: () => number} | undefined}
        | undefined;
    };
  };
};

/** Example: queryGrid() reports the visible cells without sending terminal input. */
export function queryGrid(target: Grid | null = null) {
  const grid = target ?? globalThis.__baudProbe.term;
  const {buffer, cols, rows} = grid;
  function readRow(y: number) {
    const line = buffer.active.getLine(buffer.active.baseY + y);
    if (!line) throw new Error('Missing visible line');
    const cells = Array.from({length: cols}, (_, x) => {
      const cell = line.getCell(x);
      if (!cell) throw new Error('Missing visible cell');
      return [x, cell.getChars(), cell.getWidth()] as const;
    }).filter(([, text, width]) => text || width !== 1);
    return {y, wrapped: line.isWrapped, cells};
  }
  const visible = Array.from({length: rows}, (_, y) => readRow(y)).filter((row) => row.cells.length > 0 || row.wrapped);
  return {cols, rows, visible};
}

/** Example: readScreen(page) requires a complete 80 by 24 grid. */
export async function readScreen(page: Page) {
  const result = await page.evaluate(queryGrid, null);
  assert.deepEqual([result.cols, result.rows], [80, 24]);
  return result.visible;
}

export type CheckpointPorts = {
  wait: (key: string) => Promise<void>;
  read: () => ReturnType<typeof readScreen>;
  acknowledge: (key: string) => Promise<void>;
};

/** Example: hold the erase frame until the driver has read all visible cells. */
export async function collectCheckpoints(ports: CheckpointPorts) {
  const screens: Record<string, Awaited<ReturnType<typeof readScreen>>> = {};
  for (const rate of [0, 120, 960]) {
    for (const name of Object.keys(baseline)) {
      const key = `${rate}-${name}`;
      await ports.wait(key);
      screens[key] = await ports.read();
      await ports.acknowledge(key);
    }
  }
  return screens;
}

/** Example: reject a wrong cell even when its cursor report is correct. */
export function verifyScreens(revision: string, screens: unknown) {
  assert.deepEqual(screens, expectedScreens(revision));
}

type Cell = [number, string, number];

function firstRow(...cells: Cell[]) {
  return [{y: 0, wrapped: false, cells}];
}

const wide = (value: string): Cell[] => [
  [0, value, 2],
  [1, '', 0]
];

/** Example: the insert checkpoint keeps CD two cells to the right of ab. */
export function expectedScreens(revision: string) {
  const prefixed = firstRow([0, 'A\u0600', 1]);
  const arabic = Array.from({length: 5}, (_, i): [string, ReturnType<typeof firstRow>] => [
    `U+060${i}`,
    firstRow([0, String.fromCodePoint(0x6_00 + i), 0])
  ]);
  const screen = {
    combining: firstRow([0, 'e\u0301', 1]),
    zwj: firstRow(...wide('👩\u200D'), [2, '💻', 2], [3, '', 0]),
    flag: firstRow([0, '🇬', 1], [1, '🇧', 1]),
    text: firstRow([0, '♥\uFE0E', 1]),
    emoji: firstRow([0, '♥\uFE0F', 1]),
    wide: firstRow(...wide('界')),
    ...Object.fromEntries(arabic),
    prefixed,
    isolated: revision === '5.3' ? prefixed : firstRow([0, 'A', 1], [1, '\u0600', 0]),
    wrap: [
      ...firstRow(...Array.from({length: 80}, (_, x): Cell => [x, 'X', 1])),
      {y: 1, wrapped: true, cells: [[0, 'X', 1]]}
    ],
    'double-width': firstRow([0, 'A', 1], [1, 'B', 1]),
    smooth: [],
    origin: [],
    erase: [],
    insert: firstRow([0, 'a', 1], [1, 'b', 1], [4, 'C', 1], [5, 'D', 1]),
    graphics: firstRow([0, '─', 1], [1, '─', 1])
  } satisfies Record<string, ReturnType<typeof firstRow>>;
  return Object.fromEntries(
    [0, 120, 960].flatMap((rate) => Object.entries(screen).map(([key, value]) => [`${rate}-${key}`, value] as const))
  );
}
