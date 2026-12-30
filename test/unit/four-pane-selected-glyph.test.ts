/** @file Prove selected glyph checks reject missing, stale, blank, and wrong content. */
import {expect, test} from 'bun:test';
import {captureStableMarkers} from '../replay/four-pane/restore-evidence';
import {workloadNames} from '../replay/four-pane/continuity';
import {
  allPanesReturnedToViewport,
  assessSelectedGlyphs,
  glyphMaskDice,
  provisionalGlyphDiceThreshold,
  requireCompleteSelectedGlyphs,
  requireGlyphIdentity,
  selectGlyphProbe,
  type CapturedGlyphCell,
  type SelectedGlyphEvidence,
  type SelectedGlyphProbe
} from '../replay/four-pane/selected-glyph';

const glyph = ['11110', '10001', '10001', '11110', '10000', '10000', '10000'];
const downDiagonal = ['10000', '01000', '00100', '00010', '00001'];
const upDiagonal = ['00001', '00010', '00100', '01000', '10000'];

function maskPixels(rows: readonly string[], expected: boolean) {
  const width = rows[0]?.length ?? 0;
  const height = rows.length;
  const bytes = Buffer.alloc(width * height * 4);
  for (const [y, row] of rows.entries()) {
    for (const [x, value] of [...row].entries()) {
      const offset = (y * width + x) * 4;
      const ink = value === '1';
      if (expected && ink) bytes.set([255, 255, 255, 255], offset);
      if (!expected) bytes.set(ink ? [240, 240, 240, 255] : [18, 18, 18, 255], offset);
    }
  }
  return {width, height, encoded: bytes.toString('base64')};
}

function cell(expectedRows: readonly string[], actualRows: readonly string[], column = 0): CapturedGlyphCell {
  const expected = maskPixels(expectedRows, true);
  const actual = maskPixels(actualRows, false);
  return {
    row: 0,
    column,
    glyph: 'A',
    width: expected.width,
    height: expected.height,
    expected: expected.encoded,
    actual: actual.encoded
  };
}

const probe: SelectedGlyphProbe = {
  pane: 0,
  workload: 'recap',
  uid: 'pane-0',
  generation: 4,
  marker: 'A',
  row: 0,
  column: 2,
  columns: 80,
  rows: 24
};

function verifiedEvidence(pane: number): SelectedGlyphEvidence {
  return {
    pane,
    workload: workloadNames[pane] ?? workloadNames[0],
    uid: `pane-${pane}`,
    generation: 1,
    marker: 'marker',
    status: 'verified',
    provisional: true,
    minimumAcceptedScore: provisionalGlyphDiceThreshold,
    minimumScore: 1,
    cells: [],
    frameSha256: `sha-${pane}`,
    reason: null
  };
}

test('a selected exact marker is located by its buffer row and column', () => {
  const state = {
    uid: 'pane-0',
    generation: 1,
    cols: 80,
    rows: 24,
    lines: ['prompt', 'prefix PANE-0-OK suffix'],
    fontFamily: 'monospace',
    fontSize: 10
  };

  expect(selectGlyphProbe({state, pane: 0, requested: 'PANE-0-OK'})).toMatchObject({
    status: 'ready',
    probe: {marker: 'PANE-0-OK', row: 1, column: 7, uid: 'pane-0', generation: 1}
  });
  expect(selectGlyphProbe({state, pane: 0, requested: 'PANE-1-OK'})).toMatchObject({
    status: 'incomplete',
    reason: 'No visible PANE-1-OK marker'
  });
});

test('markers with uncertain cell widths remain incomplete', () => {
  const state = {
    uid: 'pane-0',
    generation: 1,
    cols: 80,
    rows: 24,
    lines: ['wide 😀 glyph'],
    fontFamily: 'monospace',
    fontSize: 10
  };
  expect(selectGlyphProbe({state, pane: 0, requested: '😀'})).toMatchObject({
    status: 'incomplete',
    reason: 'Marker contains glyphs without a verified single-cell width'
  });
});

test('a matching per-cell Canvas mask is scored and retained for calibration', () => {
  const result = assessSelectedGlyphs({probe, captures: [cell(glyph, glyph, 2)], frameSha256: 'frame-hash'});
  expect(result).toMatchObject({
    status: 'verified',
    provisional: true,
    minimumAcceptedScore: provisionalGlyphDiceThreshold,
    marker: 'A',
    minimumScore: 1,
    frameSha256: 'frame-hash',
    cells: [{glyph: 'A', column: 2, score: 1}]
  });
});

test('every cell of a multi-character marker must match', () => {
  const pair = {...probe, marker: 'AB'};
  const first = cell(glyph, glyph, 2);
  const last = {...cell(glyph, glyph, 3), glyph: 'B'};
  const assess = (captures: (typeof first)[]) =>
    assessSelectedGlyphs({probe: pair, captures, frameSha256: 'frame-hash'}).status;
  expect(assess([first, last])).toBe('verified');
  expect(assess([first])).toBe('incomplete');
  expect(assess([first, {...last, glyph: 'C'}])).toBe('incomplete');
});

test('one-pixel reference alignment preserves the score across renderer raster placement', () => {
  const width = 16;
  const height = 24;
  const expected = Buffer.alloc(width * height * 4);
  const actual = Buffer.alloc(width * height * 4);
  for (let y = 3; y < 21; y++) {
    const expectedOffset = (y * width + 6) * 4;
    const actualOffset = (y * width + 7) * 4;
    expected.set([255, 255, 255, 255], expectedOffset);
    actual.set([240, 240, 240, 255], actualOffset);
  }
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    if (actual[offset + 3] === 0) actual.set([18, 18, 18, 255], offset);
  }
  const score = glyphMaskDice({
    cell: {
      row: 0,
      column: 0,
      glyph: 'I',
      width,
      height,
      expected: expected.toString('base64'),
      actual: actual.toString('base64')
    }
  });
  expect(score).toBe(1);
});

test('a different glyph with the same ink count fails the shape comparison', () => {
  const expected = maskPixels(downDiagonal, true);
  const actual = maskPixels(upDiagonal, false);
  const measured = {
    ...cell(downDiagonal, upDiagonal, 2),
    width: expected.width,
    height: expected.height,
    expected: expected.encoded,
    actual: actual.encoded
  };
  const score = glyphMaskDice({cell: measured});

  expect(score).not.toBeNull();
  expect(score).toBeLessThan(provisionalGlyphDiceThreshold);
  const evidence = assessSelectedGlyphs({probe, captures: [measured], frameSha256: 'frame-hash'});
  expect(evidence).toMatchObject({
    status: 'incomplete',
    provisional: true,
    minimumAcceptedScore: provisionalGlyphDiceThreshold,
    minimumScore: score,
    cells: [{glyph: 'A', score}],
    frameSha256: 'frame-hash',
    reason: 'Glyph "A" scored 0.200'
  });
});

test('a close competing glyph rejects stale pixels even when the label and ink overlap look right', () => {
  const zero = ['01110', '10001', '10001', '10101', '10001', '10001', '01110'];
  const letter = zero.with(3, '10001');
  const stale = {...cell(zero, letter, 2), glyph: '0'};
  const alternatives = [maskPixels(letter, true).encoded];
  expect(glyphMaskDice({cell: stale})).toBeGreaterThan(provisionalGlyphDiceThreshold);
  expect(glyphMaskDice({cell: {...stale, alternatives}})).toBe(0);
  const current = {...cell(zero, zero, 2), glyph: '0', alternatives};
  expect(glyphMaskDice({cell: current})).toBe(1);
});

test('a native one-pixel baseline shift survives in a seven-by-sixteen cell', () => {
  const empty = '0000000';
  const pixels = [empty, ...glyph.map((line) => `0${line}0`), ...Array.from({length: 8}, () => empty)];
  const shifted = [empty, ...pixels.slice(0, -1)];
  expect(glyphMaskDice({cell: cell(pixels, shifted)})).toBe(1);
});

test('blank and stale cell captures cannot verify selected content', () => {
  const blank = cell(glyph, ['00000', '00000', '00000', '00000', '00000', '00000', '00000'], 2);
  expect(assessSelectedGlyphs({probe, captures: [blank], frameSha256: 'blank-frame'})).toMatchObject({
    status: 'incomplete',
    minimumScore: 0,
    frameSha256: 'blank-frame'
  });

  const stale = {...cell(glyph, glyph, 2), glyph: 'B'};
  expect(assessSelectedGlyphs({probe, captures: [stale], frameSha256: 'stale-frame'})).toMatchObject({
    status: 'incomplete',
    reason: 'Missing captured glyph at column 2'
  });
});

test('all panes must return before the restore sample can continue', () => {
  expect(allPanesReturnedToViewport({boxes: [{x: 0}, {x: 20}, {x: 40}, {x: 60}]})).toBe(true);
  expect(allPanesReturnedToViewport({boxes: [{x: 0}, {x: 20}, null, {x: 60}]})).toBe(false);
  expect(allPanesReturnedToViewport({boxes: [{x: 0}, {x: 20}, {x: -1}]})).toBe(false);
});

test('a changed mount identity makes the post-restore glyph evidence incomplete', () => {
  const evidence = verifiedEvidence(0);
  expect(requireGlyphIdentity({evidence, baseline: {uid: 'replacement', generation: 1}})).toMatchObject({
    status: 'incomplete',
    reason: 'Terminal UID changed during restore',
    minimumScore: 1
  });
  expect(requireGlyphIdentity({evidence, baseline: {uid: 'pane-0', generation: 2}})).toMatchObject({
    status: 'incomplete',
    reason: 'Terminal generation changed during restore'
  });
});

test('a complete restore requires exactly one verified selected marker per pane', () => {
  const complete = [0, 1, 2, 3].map((pane) => verifiedEvidence(pane));
  expect(requireCompleteSelectedGlyphs(complete)).toBeNull();
  expect(requireCompleteSelectedGlyphs(complete.slice(1))).toBe(
    'Expected one selected-glyph result for each of four panes'
  );
  expect(requireCompleteSelectedGlyphs([...complete, verifiedEvidence(0)])).toBe(
    'Expected one selected-glyph result for each of four panes'
  );
  const incomplete = complete.map((item, pane) => (pane === 2 ? {...item, status: 'incomplete' as const} : item));
  expect(requireCompleteSelectedGlyphs(incomplete)).toContain('Chafa: incomplete');
});

test('only a space can match a uniform cell, and it cannot contain leftover ink', () => {
  const blank = glyph.map((line) => '0'.repeat(line.length));
  expect(glyphMaskDice({cell: {...cell(blank, blank), glyph: ' '}})).toBe(1);
  expect(glyphMaskDice({cell: {...cell(blank, glyph), glyph: ' '}})).toBe(0);
  expect(glyphMaskDice({cell: cell(blank, blank)})).toBe(0);
});

test('a moving marker is resampled without replacing a scored mismatch on another pane', async () => {
  const accepted = [0, 1, 2, 3].map((pane) => verifiedEvidence(pane));
  const changed = {
    ...verifiedEvidence(0),
    status: 'incomplete' as const,
    reason: 'Buffer marker changed before raster comparison'
  };
  const mismatch = {...verifiedEvidence(1), status: 'incomplete' as const, reason: 'wrong glyph'};
  const result = await captureStableMarkers(
    async () => [changed, mismatch, ...accepted.slice(2)],
    async () => accepted
  );
  expect(result.superseded).toEqual([changed]);
  expect(result.evidence[0]).toEqual(accepted[0]);
  expect(result.evidence[1]).toEqual(mismatch);
  expect(result.failure).toContain('wrong glyph');
});

test('a continuously changing marker exhausts the bounded retry and remains incomplete', async () => {
  const changed = {
    ...verifiedEvidence(0),
    status: 'incomplete' as const,
    reason: 'Buffer marker changed before raster comparison'
  };
  const read = async () => [changed, ...[1, 2, 3].map((pane) => verifiedEvidence(pane))];
  const result = await captureStableMarkers(read, read);
  expect(result.superseded).toHaveLength(3);
  expect(result.failure).toContain(changed.reason);
});

test('a half-pixel horizontal advance distributes a stroke across two columns', () => {
  const centered = Array.from({length: 6}, () => '00100');
  const split = Array.from({length: 6}, () => '00110');
  expect(glyphMaskDice({cell: cell(centered, split)})).toBeCloseTo(1);
  const distant = Array.from({length: 6}, () => '00001');
  expect(glyphMaskDice({cell: cell(centered, distant)})).toBe(0);
});

test('the Canvas baseline can sit two pixels lower but not three', () => {
  const empty = '0000000';
  const pixels = [empty, ...glyph.map((line) => `0${line}0`), ...Array.from({length: 8}, () => empty)];
  const shifted = (offset: number) => [...Array.from({length: offset}, () => empty), ...pixels.slice(0, -offset)];
  const within = cell(pixels, shifted(2));
  const beyond = cell(pixels, shifted(3));
  expect(glyphMaskDice({cell: within})).toBe(1);
  expect(glyphMaskDice({cell: beyond})).toBeLessThan(1);
});

test('recap restore selects the scene independently of the rotating quadrant', () => {
  for (const marker of ['07 comm', '12 revi', '03 rele']) {
    const state = {
      uid: 'pane-0',
      generation: 1,
      cols: 10,
      rows: 9,
      lines: ['▗▖▘▝', '09 ' + marker],
      fontFamily: 'monospace',
      fontSize: 10
    };
    expect(selectGlyphProbe({state, pane: 0, requested: undefined})).toMatchObject({
      status: 'ready',
      probe: {marker, column: 3, row: 1}
    });
    expect(selectGlyphProbe({state: {...state, lines: ['▗▖▘▝']}, pane: 0, requested: undefined})).toMatchObject({
      status: 'incomplete'
    });
  }
});
