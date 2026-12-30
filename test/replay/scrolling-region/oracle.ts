/** @file Build a scrolling-region trace and derive row order without parsing VT bytes. */
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';

const CSI = '\u001B[';
const ESC = '\u001B';
const encode = (text: string) => new TextEncoder().encode(text);

export const geometry = {columns: 12, rows: 8} as const;
export const stressCycles = 12;
export const stressSeed = 9600;

export type ExpectedFrame = Readonly<{
  id: string;
  rows: readonly string[];
  cursor: readonly [number, number];
  scrollback: number;
  storedRows: readonly string[];
  redBoldRow: number | null;
  guardRows: readonly number[];
}>;

export type TraceStep = Readonly<{id: string; baseline: boolean; bytes: Uint8Array; expected: ExpectedFrame}>;

type Checkpoint = Pick<ExpectedFrame, 'cursor' | 'guardRows'> & Readonly<{baseline?: boolean}>;

const position = (row: number) => `${CSI}${row};1H`;

function initialScreen(): string {
  const labels = ['TOP', '02', '03', '04', '05', '06', '07', 'BOT'];
  const writes = labels.map((label, index) => {
    const style = label === '03' ? `${CSI}1;31m` : `${CSI}0m`;
    return `${position(index + 1)}${style}${label}${CSI}0m`;
  });
  return `${CSI}0m${CSI}r${CSI}?6l${CSI}?25l${CSI}2J${writes.join('')}${CSI}2;7r${CSI}?6h${position(1)}`;
}

function innerScreen(): string {
  const labels = ['OUT2', 'IN3', 'IN4', 'IN5', 'OUT6', 'OUT7'];
  const writes = labels.map((label, index) => `${position(index + 2)}${CSI}0m${label}`);
  return `${CSI}?6l${CSI}r${writes.join('')}${CSI}3;5r${CSI}?6h${position(1)}`;
}

/** Models row movement as array operations, independently of the escape encoder. */
export function buildScrollingRegionTrace(): readonly TraceStep[] {
  const rows = ['TOP', '02', '03', '04', '05', '06', '07', 'BOT'];
  const steps: TraceStep[] = [];
  const storedRows: string[] = [];
  const record = (id: string, input: string, {cursor, guardRows, baseline = false}: Checkpoint) => {
    const redBoldRow = rows.indexOf('03');
    const expected: ExpectedFrame = {
      id,
      rows: [...rows],
      cursor,
      scrollback: storedRows.length,
      storedRows: [...storedRows],
      redBoldRow: redBoldRow === -1 ? null : redBoldRow,
      guardRows
    };
    steps.push({id, baseline, bytes: encode(input), expected});
  };
  const up = (top: number, bottom: number) => {
    rows.splice(top, 1);
    rows.splice(bottom, 0, '');
  };
  const down = (top: number, bottom: number) => {
    rows.splice(bottom, 1);
    rows.splice(top, 0, '');
  };
  const outerGuards = [0, 7];
  const innerGuards = [0, 1, 5, 6, 7];

  record('outer-setup', initialScreen(), {cursor: [0, 1], guardRows: outerGuards, baseline: true});
  up(1, 6);
  record('outer-ind', `${position(6)}${ESC}D`, {cursor: [0, 6], guardRows: outerGuards});
  down(1, 6);
  record('outer-ri', `${position(1)}${ESC}M`, {cursor: [0, 1], guardRows: outerGuards});
  rows.splice(6, 1);
  rows.splice(3, 0, '');
  record('outer-il', `${position(3)}${CSI}L`, {cursor: [0, 3], guardRows: outerGuards});
  rows.splice(4, 1);
  rows.splice(6, 0, '');
  record('outer-dl', `${position(4)}${CSI}M`, {cursor: [0, 4], guardRows: outerGuards});
  up(1, 6);
  record('outer-scroll-up', `${CSI}S`, {cursor: [0, 4], guardRows: outerGuards});
  down(1, 6);
  record('outer-scroll-down', `${CSI}T`, {cursor: [0, 4], guardRows: outerGuards});

  rows.splice(1, 6, 'OUT2', 'IN3', 'IN4', 'IN5', 'OUT6', 'OUT7');
  record('inner-setup', innerScreen(), {cursor: [0, 2], guardRows: innerGuards, baseline: true});
  up(2, 4);
  record('inner-ind', `${position(3)}${ESC}D`, {cursor: [0, 4], guardRows: innerGuards});
  down(2, 4);
  record('inner-ri', `${position(1)}${ESC}M`, {cursor: [0, 2], guardRows: innerGuards});

  rows[2] = '┌──┐';
  record('dec-graphics', `${CSI}?6l${CSI}2;7r${CSI}?6h${position(2)}${ESC}(0lqqk${ESC}(B`, {
    cursor: [4, 2],
    guardRows: innerGuards
  });
  rows[2] = 'ascii';
  record('restore-full-screen', `${CSI}r${CSI}?6l${ESC}(B${position(3)}${CSI}0mascii${position(1)}`, {
    cursor: [0, 0],
    guardRows: [0, 7]
  });
  storedRows.push(rows[0]);
  up(0, 7);
  record('next-full-screen-scroll', `${position(8)}${ESC}D`, {cursor: [0, 7], guardRows: []});
  return steps;
}

/** The digest pins the concatenated byte stream, regardless of chunk schedule. */
export function traceDigest(steps: readonly TraceStep[]): string {
  const hash = createHash('sha256');
  for (const step of steps) hash.update(step.bytes);
  return hash.digest('hex');
}

/** Split inside CSI and character-set sequences in a repeatable stress schedule. */
export function stressChunks(bytes: Uint8Array, cycle: number): readonly Uint8Array[] {
  const first = Math.min(bytes.length, 1 + ((stressSeed + cycle) % 3));
  const second = Math.min(bytes.length, first + 2 + (cycle % 2));
  return [bytes.subarray(0, first), bytes.subarray(first, second), bytes.subarray(second)].filter(
    (chunk) => chunk.length > 0
  );
}

/** Example: compareFrame(expectation, actual) rejects a stale guard row. */
export function compareFrame(
  expected: ExpectedFrame,
  actual: Pick<ExpectedFrame, 'rows' | 'cursor' | 'scrollback' | 'redBoldRow' | 'storedRows'>
): string[] {
  const mismatches: string[] = [];
  for (let row = 0; row < geometry.rows; row++) {
    if (expected.rows[row] !== actual.rows[row])
      mismatches.push(`row ${row + 1}: ${expected.rows[row]} != ${actual.rows[row]}`);
  }
  if (expected.cursor[0] !== actual.cursor[0] || expected.cursor[1] !== actual.cursor[1])
    mismatches.push(`cursor: ${expected.cursor} != ${actual.cursor}`);
  if (expected.scrollback !== actual.scrollback)
    mismatches.push(`scrollback: ${expected.scrollback} != ${actual.scrollback}`);
  if (!isDeepStrictEqual(expected.storedRows, actual.storedRows)) mismatches.push('stored scrollback rows differ');
  if (expected.redBoldRow !== actual.redBoldRow)
    mismatches.push(`red bold row: ${expected.redBoldRow} != ${actual.redBoldRow}`);
  return mismatches;
}
