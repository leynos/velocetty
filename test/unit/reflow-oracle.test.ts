/** @file Pin the mixed-width trace and prove its reflow assertions reject corruption. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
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
import {cellDifferences} from '../replay/reflow/compare-cells';
import {compareReflow} from '../replay/reflow/compare';
import {boundFit} from '../replay/reflow/fit';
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

test('splitter fit checks detect wrong pane dimensions even with a matching PTY', () => {
  const dragged = {...frame, cursor: [8, 7] as const, rows: 15, scrollback: 0, lastPtySize: '15 12'};
  const fit = {columns: 12, rows: 15};
  expect(compareReflow('primary-original', dragged, 1, fit)).toEqual([]);
  expect(compareReflow('primary-original', {...dragged, cursor: [8, 5]}, 1, fit)).toContain('cursor');
  expect(compareReflow('primary-original', dragged, 1, {...fit, columns: 13})).toContain('splitter geometry');
  expect(compareReflow('primary-original', dragged, 1, {...fit, rows: 16})).toContain('geometry');
  expect(compareReflow('primary-narrow', dragged, 1, fit)).toContain('geometry');
  expect(compareReflow('primary-original', {...dragged, scrollback: 2}, 1, fit)).toContain('scrollback');
});

test('alternate rows still require valid wide-cell continuations', () => {
  const lines = ['ALTabcdefghi', 'jk界Z', 'A複合e\u0301-12345', '6789', '', ''].map((text, index) => ({
    text,
    wrapped: index === 1 || index === 3,
    cells: index === 1 ? [cell('界', 2), cell('', 0)] : []
  }));
  const alternate: Frame = {...frame, lines, buffer: 'alternate', cursor: [4, 3], scrollback: 0, selection: ''};
  expect(compareReflow('alternate-original', alternate, 1)).toEqual([]);
  lines[1].cells[1] = cell('', 1);
  expect(compareReflow('alternate-original', alternate, 1)).toEqual(['wide continuation after 界 at column 0']);
});

test('placement, silent PTY and selection failures remain distinguishable', () => {
  const drift = {...frame, selection: '', cursor: [0, 0] as const, scrollback: 0, lastPtySize: '6 9'};
  expect(compareReflow('primary-restored', drift, 2)).toEqual([
    'unexpected application or PTY output',
    'PTY size notification',
    'selection',
    'cursor',
    'scrollback'
  ]);
});

const neverSettled = () => new Promise<void>(() => {});

test('a continuously resizing pane fails with the stalled phase', async () => {
  await expect(boundFit('after refocus', neverSettled, 5)).rejects.toThrow('did not settle after refocus within 5 ms');
  await expect(boundFit('before drag', async () => {})).resolves.toBeUndefined();
});

const alternateFrame: Frame = {
  ...frame,
  buffer: 'alternate',
  cursor: [4, 3],
  scrollback: 0,
  selection: '',
  lines: ['ALTabcdefghi', 'jk界Z', 'A複合e\u0301-12345', '6789', '', ''].map((text, i) => ({
    text,
    wrapped: i === 1 || i === 3,
    cells: []
  }))
};

for (const [id, source, columns, cursor, scrollback, selection] of [
  ['primary-wide', frame, 16, [8, 4], 0, 'abc'],
  ['primary-returned', frame, 12, [8, 5], 2, ''],
  ['alternate-narrow', alternateFrame, 9, [4, 3], 0, ''],
  ['alternate-wide', alternateFrame, 16, [4, 3], 0, '']
] as const) {
  test(`${id} checks the fixed grid, cursor, scrollback and selection independently`, () => {
    const matching: Frame = {...source, columns, rows: 6, cursor, scrollback, selection, lastPtySize: `6 ${columns}`};
    expect(compareReflow(id, matching, 1)).toEqual([]);
    // Keep the PTY consistent so only the named checkpoint can reject a wrong grid.
    const changes: readonly [Partial<Frame>, string][] = [
      [{columns: columns + 1, lastPtySize: `6 ${columns + 1}`}, 'geometry'],
      [
        {rows: 7, lines: [...source.lines, {text: '', wrapped: false, cells: []}], lastPtySize: `7 ${columns}`},
        'geometry'
      ],
      [{cursor: [cursor[0] + 1, cursor[1]]}, 'cursor'],
      [{cursor: [cursor[0], cursor[1] + 1]}, 'cursor'],
      [{scrollback: scrollback + 1}, 'scrollback'],
      [{selection: selection === '' ? 'abc' : ''}, 'selection']
    ];
    for (const [change, difference] of changes) {
      expect(compareReflow(id, {...matching, ...change}, 1)).toEqual([difference]);
    }
  });
}

test('alternate rows retain their positions even when the cursor and paragraphs are unchanged', () => {
  const blank = {text: '', wrapped: false, cells: []};
  const shifted = [blank, ...alternateFrame.lines.slice(0, -1)];
  const truncated = alternateFrame.lines.slice(0, -1);
  const extra = [...alternateFrame.lines, blank];
  for (const lines of [shifted, truncated, extra]) {
    expect(compareReflow('alternate-original', {...alternateFrame, lines}, 1)).toEqual([
      'alternate-screen no-reflow policy'
    ]);
  }
});

test('alternate physical rows must not reflow even when logical paragraphs are unchanged', () => {
  const lines = alternateFrame.lines.map((line, i) => ({...line, text: ['ALTabcdefgh', 'ijk界Z'][i] ?? line.text}));
  expect(compareReflow('alternate-original', {...alternateFrame, lines}, 1)).toEqual([
    'alternate-screen no-reflow policy'
  ]);
});

test('both primary and alternate checkpoints require the intended buffer type', () => {
  expect(compareReflow('alternate-original', {...alternateFrame, buffer: 'normal'}, 1)).toContain('buffer type');
  expect(compareReflow('primary-original', {...frame, buffer: 'alternate'}, 1)).toContain('buffer type');
});

test('fixed geometry rejects a wrong column or row count', () => {
  expect(compareReflow('primary-narrow', frame, 1)).toContain('geometry');
  expect(compareReflow('primary-original', {...frame, rows: 15, lastPtySize: '15 12'}, 1)).toContain('geometry');
});

test('joining arbitrary wraps preserves the complete text with at most one leading continuation', () => {
  const arbitraryLines = fc.array(fc.record({text: fc.string(), wrapped: fc.boolean()}));
  fc.assert(
    fc.property(arbitraryLines, (lines) => {
      const result = logicalLines(lines);
      const visible = lines.filter((line) => line.wrapped || line.text.length > 0);
      const expected: string[] = [];
      for (const line of visible) {
        if (!line.wrapped || expected.length === 0) expected.push('');
        expected[expected.length - 1] += line.text;
      }
      expect(result).toEqual(expected);
      expect(result.join('')).toBe(visible.map((line) => line.text).join(''));
      expect(result.length).toBeLessThanOrEqual(visible.filter((line) => !line.wrapped).length + 1);
    }),
    {numRuns: fastCheckRunCount(), seed: 348}
  );
});

test('chunking preserves arbitrary byte arrays and bounds the initial cut', () => {
  fc.assert(
    fc.property(fc.uint8Array({maxLength: 64}), fc.integer({min: 0, max: 1000}), (bytes, cycle) => {
      const chunks = stressChunks(bytes, cycle);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes));
      if (bytes.length > 0) expect(chunks[0].length).toBeLessThanOrEqual(3);
    }),
    {numRuns: fastCheckRunCount(), seed: 349}
  );
});

test('wide cells require a zero-width continuation at every column', () => {
  fc.assert(
    fc.property(
      fc.integer({min: 0, max: 79}),
      fc.constantFrom('界', '複', '合'),
      fc.integer({min: 1, max: 2}),
      (column, glyph, wrongWidth) => {
        const prefix = Array.from({length: column}, () => cell('x', 1));
        const row = [...prefix, cell(glyph, 2)];
        const text = 'x'.repeat(column) + glyph;
        const differences = (cells: typeof row) => cellDifferences('primary-original', [{text, wrapped: false, cells}]);
        const fault = [`wide continuation after ${glyph} at column ${column}`];
        expect(differences([...row, cell('', 0)])).toEqual([]);
        expect(differences(row)).toEqual(fault);
        expect(differences([...row, cell('', wrongWidth)])).toEqual(fault);
      }
    ),
    {numRuns: fastCheckRunCount(), seed: 350}
  );
});
