/** @file Define the mixed-width resize trace and independent buffer expectations. */
import {createHash} from 'node:crypto';

const ESC = '\u001B';
export const initialColumns = 12;
export const initialRows = 6;
export const stressCycles = 10;
export const primaryParagraphs = ['abcdefghijk界Z', '複合e\u0301-123456789', 'plain/end', 'TAIL123456789', 'SENTINEL'];
export const alternateParagraphs = ['ALTabcdefghijk界Z', 'A複合e\u0301-123456789'];
export const primaryBytes = new TextEncoder().encode(`${ESC}[?25l${ESC}[2J${ESC}[H${primaryParagraphs.join('\r\n')}`);
export const noSentinelBytes = new TextEncoder().encode(
  `${ESC}[?25l${ESC}[2J${ESC}[H${primaryParagraphs.slice(0, -1).join('\r\n')}`
);
export const alternateBytes = new TextEncoder().encode(
  `${ESC}[?1049h${ESC}[?25l${ESC}[2J${ESC}[H${alternateParagraphs.join('\r\n')}`
);
export const returnBytes = new TextEncoder().encode(`${ESC}[?1049l`);

export type Cell = readonly (string | number | boolean)[];
export type Line = Readonly<{text: string; wrapped: boolean; cells: readonly Cell[]}>;
export type Frame = Readonly<{
  columns: number;
  rows: number;
  buffer: string;
  cursor: readonly [number, number];
  scrollback: number;
  selection: string;
  lines: readonly Line[];
  writeCount: number;
  lastPtySize: string;
}>;

/** Example: logicalLines([{text: 'ab', wrapped: false}, {text: 'cd', wrapped: true}]) returns ['abcd']. */
export function logicalLines(lines: readonly Pick<Line, 'text' | 'wrapped'>[]): string[] {
  const result: string[] = [];
  for (const line of lines) {
    if (!line.text && !line.wrapped) continue;
    if (line.wrapped && result.length > 0) result[result.length - 1] += line.text;
    else result.push(line.text);
  }
  return result;
}

/** Example: fixtureDigest() pins the exact three input byte sequences. */
export function fixtureDigest(): string {
  const hash = createHash('sha256');
  for (const bytes of [primaryBytes, alternateBytes, returnBytes]) hash.update(bytes);
  return hash.digest('hex');
}

/** Example: stressChunks(primaryBytes, 0) joins back to primaryBytes. */
export function stressChunks(bytes: Uint8Array, cycle: number): readonly Uint8Array[] {
  const first = Math.min(bytes.length, 1 + ((9600 + cycle) % 3));
  const second = Math.min(bytes.length, first + 2 + (cycle % 3));
  const wideStart = bytes.indexOf(231); // First UTF-8 byte of 界.
  const middle = wideStart === -1 ? Math.floor(bytes.length / 2) : wideStart + 1 + (cycle % 2);
  const boundaries = [0, first, second, middle, bytes.length].toSorted((a, b) => a - b);
  const chunks: Uint8Array[] = [];
  for (let index = 1; index < boundaries.length; index++) {
    if (boundaries[index] > boundaries[index - 1])
      chunks.push(bytes.subarray(boundaries[index - 1], boundaries[index]));
  }
  return chunks;
}
