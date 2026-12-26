/** @file Pin the mixed-width trace and prove its reflow assertions reject corruption. */
import {expect, test} from 'bun:test';
import {
  alternateBytes,
  fixtureDigest,
  logicalLines,
  noSentinelBytes,
  primaryBytes,
  primaryParagraphs,
  returnBytes,
  stressChunks,
  stressCycles
} from '../replay/reflow/oracle';
import {compareReflow} from '../replay/reflow/compare';
import type {Frame} from '../replay/reflow/oracle';

const cell = (chars: string, width: number) => [chars, width, 0, 0, false, false, false, false] as const;
const frame: Frame = {
  columns: 12,
  rows: 6,
  buffer: 'normal',
  cursor: [8, 5],
  scrollback: 2,
  selection: 'abc',
  lines: primaryParagraphs.map((text) => ({text, wrapped: false, cells: []})),
  writeCount: 1,
  lastPtySize: '6 12'
};

/** Example: a chunk boundary inside 界 returns true. */
function splitsWideCharacter(bytes: Uint8Array, chunks: readonly Uint8Array[]): boolean {
  const wideStart = bytes.indexOf(231); // First UTF-8 byte of 界.
  let position = 0;
  for (const chunk of chunks.slice(0, -1)) {
    position += chunk.length;
    if (position > wideStart && position < wideStart + 3) return true;
  }
  return false;
}

test('pins the fixture and splits CSI and a wide UTF-8 character without changing input', () => {
  expect(fixtureDigest()).toBe('38f9c0c04bc6bb4fef201d19b3ad9a55171b79889ad3ddb4848464cac2cfacfc');
  const noSentinel = new TextDecoder().decode(noSentinelBytes);
  expect(noSentinel).toContain('TAIL123456789');
  expect(noSentinel).not.toContain('SENTINEL');
  const schedules = [primaryBytes, alternateBytes, returnBytes].flatMap((bytes) =>
    Array.from({length: stressCycles}, (_, cycle) => ({bytes, chunks: stressChunks(bytes, cycle)}))
  );
  for (const {bytes, chunks} of schedules) {
    expect(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))).toEqual(Buffer.from(bytes));
    expect(chunks[0]?.length).toBeLessThanOrEqual(3);
    if (bytes !== returnBytes) expect(splitsWideCharacter(bytes, chunks)).toBe(true);
  }
});

test('joins soft wraps while keeping explicit paragraphs distinct', () => {
  expect(
    logicalLines([
      {text: 'abcdefghijk', wrapped: false},
      {text: '界Z', wrapped: true},
      {text: 'next', wrapped: false}
    ])
  ).toEqual(['abcdefghijk界Z', 'next']);
});

test('rejects a corrupted logical line and wide continuation cell', () => {
  expect(compareReflow('primary-original', frame, 1)).toEqual([]);
  const staleLine = {
    ...frame,
    lines: frame.lines.map((line, index) => (index === 3 ? {...line, text: 'TAIL12345'} : line))
  };
  expect(compareReflow('primary-original', staleLine, 1)).toContain('logical lines');
  const brokenCell = {
    ...frame,
    lines: frame.lines.map((line, index) => (index === 0 ? {...line, cells: [cell('界', 2), cell('', 1)]} : line))
  };
  expect(compareReflow('primary-original', brokenCell, 1)).toContain('wide continuation after 界 at column 0');
  expect(compareReflow('primary-original', frame, 2)).toContain('unexpected application or PTY output');
});

test('accepts a splitter that changes PTY height without changing its width', () => {
  const dragged = {...frame, rows: 15, scrollback: 0, selection: '', lastPtySize: '15 12'};
  expect(compareReflow('splitter-drag', dragged, 1)).toEqual([]);
  expect(compareReflow('splitter-drag', {...dragged, rows: 6, lastPtySize: '6 12'}, 1)).toContain(
    'splitter geometry or scrollback'
  );
});
