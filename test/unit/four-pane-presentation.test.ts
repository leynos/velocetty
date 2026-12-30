/** @file Prove timed pane raster checks reject wrong glyphs and incomplete evidence. */
import {markerFailures, scheduledSampleFailures} from '../replay/four-pane/sample-policy';
import {expect, test} from 'bun:test';

import {beforePanes, afterPanes} from '../testUtils/four-pane-raster';
import {hasVisibleRasterInk} from '../replay/four-pane/presented';
import type {CapturedGlyphCell} from '../replay/four-pane/glyph-mask';
import {rasterCellArea} from '../replay/four-pane/captures';
import {readPngDimensions} from '../replay/four-pane/raster-geometry';
import {
  assessDashboardRaster,
  assessPaneRaster,
  inspectPaneDelta,
  retainVerifiedPaneCheckpoints,
  requireCompletePresentedCheckpoints,
  terminalIdentityFailure,
  type PaneCheckpointState,
  type PaneCheckpoint
} from '../replay/four-pane/presented';

const workloadNames = ['recap', 'Notcurses', 'Chafa', 'dashboard'] as const;

function paneAt(panes: readonly PaneCheckpointState[], index: number) {
  const pane = panes.at(index);
  if (!pane) throw new Error(`Missing pane fixture ${index}`);
  return pane;
}

function glyphCell(glyph: string, actualGlyph = glyph, row = 0, column = 0): CapturedGlyphCell {
  const width = 8;
  const height = 8;
  const makePixels = (value: string, alpha: boolean) => {
    const pixels = Buffer.alloc(width * height * 4);
    const seed = value.codePointAt(0) ?? 0;
    for (let bit = 0; bit < 8; bit++) {
      if ((seed & (1 << bit)) === 0) continue;
      const offset = bit * 4;
      if (alpha) pixels[offset + 3] = 255;
      else pixels.fill(255, offset, offset + 3);
    }
    return pixels.toString('base64');
  };
  return {
    row,
    column,
    glyph,
    width,
    height,
    expected: makePixels(glyph, true),
    actual: makePixels(actualGlyph, false)
  };
}

function evidenceFor(checkpoint: PaneCheckpoint) {
  return checkpoint.cells.map(({row, column}) => {
    const glyph = [...checkpoint.witness][column - checkpoint.column];
    if (!glyph) throw new Error('Missing witness glyph in fixture');
    return glyphCell(glyph, glyph, row, column);
  });
}

test('matching pane-specific buffer changes have visible raster cells', () => {
  const results = [0, 1, 2].map((pane) => {
    const delta = inspectPaneDelta(paneAt(beforePanes, pane), paneAt(afterPanes, pane), pane);
    expect(delta.status).toBe('ready');
    if (delta.status !== 'ready') throw new Error('Expected a changing workload witness');
    return assessPaneRaster(delta.checkpoint, evidenceFor(delta.checkpoint));
  });

  const dashboard = assessDashboardRaster({
    presentationMs: 120,
    expectedCells: [6, 7, 8],
    visibleChangedCells: [6, 7, 8],
    matchedGlyphCells: [6, 7, 8],
    confirmedGlyphCells: [6, 7, 8].map((column) => ({row: 9, column}))
  });
  expect([...results, dashboard].map(({status}) => status)).toEqual(['verified', 'verified', 'verified', 'verified']);
  expect(() => requireCompletePresentedCheckpoints([...results, dashboard])).not.toThrow();
  const markers = {status: 'complete' as const, missing: []};
  expect(markerFailures({step: 2, checkpoint: 'final', markers})).toEqual([]);
  expect(
    scheduledSampleFailures({step: 2, restoreGlyphFailure: null, markers, presented: [...results, dashboard]})
  ).toEqual([]);
});

test('a right-aligned timer width change compares the same absolute terminal columns', () => {
  const before = {
    ...paneAt(beforePanes, 1),
    lines: ['notcurses-demo', '║        9.99s box']
  };
  const after = {
    ...paneAt(afterPanes, 1),
    lines: ['notcurses-demo', '║       10.00s box']
  };

  const result = inspectPaneDelta(before, after, 1);
  expect(result.status).toBe('ready');
  if (result.status !== 'ready') throw new Error('Expected a changing Notcurses timer witness');
  expect(result.checkpoint.cells.map(({column}) => column)).toEqual([8, 9, 11, 12]);
});

test('a pane checkpoint retry cannot cross terminal UID or generation changes', () => {
  const before = paneAt(beforePanes, 0);
  const after = paneAt(afterPanes, 0);
  expect(inspectPaneDelta(before, {...after, uid: 'replacement'}, 0)).toMatchObject({
    status: 'incomplete',
    reason: 'Terminal UID changed'
  });
  expect(inspectPaneDelta(before, {...after, generation: after.generation + 1}, 0)).toMatchObject({
    status: 'incomplete',
    reason: 'Terminal generation changed'
  });
  expect(terminalIdentityFailure(before, {...after, uid: 'replacement'})).toBe('Terminal UID changed');
  expect(terminalIdentityFailure(before, {...after, generation: after.generation + 1})).toBe(
    'Terminal generation changed'
  );
  expect(terminalIdentityFailure(before, after)).toBeNull();
});

test('a retry retains one full verified pane pair without combining cell evidence', () => {
  const firstPair = {
    pane: 0,
    workload: 'recap' as const,
    status: 'verified' as const,
    marker: '▘',
    expectedCells: [
      {row: 0, column: 1},
      {row: 0, column: 2}
    ],
    confirmedCells: [
      {row: 0, column: 1},
      {row: 0, column: 2}
    ],
    reason: null,
    attempt: 1,
    elapsedMs: 197,
    beforeUid: 'pane-0',
    afterUid: 'pane-0',
    beforeGeneration: 1,
    afterGeneration: 1,
    beforeHash: 'before-pair-hash',
    afterHash: 'after-pair-hash'
  };
  const laterIncomplete = {
    pane: 0,
    workload: 'recap' as const,
    status: 'incomplete' as const,
    marker: '▝',
    expectedCells: [{row: 0, column: 3}],
    confirmedCells: [],
    reason: 'No changing recap marker cells',
    attempt: 2,
    elapsedMs: 460,
    beforeUid: 'pane-0',
    afterUid: 'pane-0',
    beforeGeneration: 1,
    afterGeneration: 1,
    beforeHash: 'retry-before-hash',
    afterHash: 'retry-after-hash'
  };
  const otherPane = {
    pane: 1,
    workload: 'Notcurses' as const,
    status: 'verified' as const,
    marker: 'notcurses-demo',
    expectedCells: [{row: 1, column: 4}],
    confirmedCells: [{row: 1, column: 4}],
    reason: null,
    attempt: 2,
    elapsedMs: 460,
    beforeUid: 'pane-1',
    afterUid: 'pane-1',
    beforeGeneration: 2,
    afterGeneration: 2,
    beforeHash: 'notcurses-before-hash',
    afterHash: 'notcurses-after-hash'
  };

  const retained = retainVerifiedPaneCheckpoints([firstPair], [laterIncomplete, otherPane]);

  expect(retained).toEqual([firstPair, {...otherPane, attempt: 2, elapsedMs: 460}]);

  const replacement = {...laterIncomplete, beforeUid: 'replacement', afterUid: 'replacement'};
  expect(retainVerifiedPaneCheckpoints([firstPair], [replacement])).toEqual([replacement]);
});

test('swapped pane states and raster evidence cannot satisfy another pane checkpoint', () => {
  const swapped = afterPanes.toReversed();
  const delta = inspectPaneDelta(paneAt(beforePanes, 0), paneAt(swapped, 0), 0);
  expect(delta).toMatchObject({status: 'incomplete', pane: 0});

  const correct = inspectPaneDelta(paneAt(beforePanes, 0), paneAt(afterPanes, 0), 0);
  if (correct.status !== 'ready') throw new Error('Expected a changing recap witness');
  const wrongPaneEvidence = evidenceFor(correct.checkpoint).map((cell) => glyphCell('W', 'W', cell.row, cell.column));
  expect(assessPaneRaster(correct.checkpoint, wrongPaneEvidence).status).toBe('incomplete');
});

test('visible changed pixels depicting the wrong glyph fail the timed checkpoint', () => {
  const delta = inspectPaneDelta(paneAt(beforePanes, 1), paneAt(afterPanes, 1), 1);
  if (delta.status !== 'ready') throw new Error('Expected a changing timer witness');
  const evidence = evidenceFor(delta.checkpoint).map((cell) => glyphCell(cell.glyph, 'W', cell.row, cell.column));
  expect(evidence.every(({actual}) => hasVisibleRasterInk(actual))).toBe(true);
  expect(assessPaneRaster(delta.checkpoint, evidence)).toMatchObject({
    status: 'incomplete',
    reason: expect.stringContaining('does not match')
  });
});

test('a matching reference is rejected when an alternative glyph scores as well', () => {
  const delta = inspectPaneDelta(paneAt(beforePanes, 1), paneAt(afterPanes, 1), 1);
  if (delta.status !== 'ready') throw new Error('Expected a changing timer witness');
  const evidence = evidenceFor(delta.checkpoint).map((cell) => ({
    ...cell,
    alternatives: [cell.expected]
  }));
  expect(assessPaneRaster(delta.checkpoint, evidence)).toMatchObject({
    status: 'incomplete',
    reason: expect.stringContaining('does not match')
  });
});

test('a changed but mismatched workload marker remains incomplete', () => {
  const wrong = {...paneAt(afterPanes, 2), lines: ['BAUD-CHAFA-4-NOT-A-STYLE']};
  expect(inspectPaneDelta(paneAt(beforePanes, 2), wrong, 2)).toMatchObject({
    status: 'incomplete',
    reason: 'No visible Chafa content witness'
  });
});

test('empty cell proofs and a missing pane result cannot pass the completion gate', () => {
  const delta = inspectPaneDelta(paneAt(beforePanes, 0), paneAt(afterPanes, 0), 0);
  if (delta.status !== 'ready') throw new Error('Expected a changing recap witness');

  expect(assessPaneRaster({...delta.checkpoint, cells: []}, [])).toMatchObject({status: 'incomplete'});
  expect(() => requireCompletePresentedCheckpoints([])).toThrow(
    'Expected one presented checkpoint for each of four panes'
  );
});

test('one incomplete pane fails a structurally complete checkpoint set', () => {
  const evidence = workloadNames.map((workload, pane) => ({
    pane,
    workload,
    status: pane === 2 ? ('incomplete' as const) : ('verified' as const),
    marker: workload,
    expectedCells: [{row: 0, column: 0}],
    confirmedCells: pane === 2 ? [] : [{row: 0, column: 0}],
    reason: pane === 2 ? 'blank raster cell' : null
  }));
  expect(() => requireCompletePresentedCheckpoints(evidence)).toThrow('Presented checkpoint incomplete');
});

test('raster cell coordinates partition a captured terminal grid', () => {
  expect(rasterCellArea({row: 1, column: 2}, 4, 2, 40, 20)).toEqual({x: 20, y: 10, width: 10, height: 10});
  expect(() => rasterCellArea({row: 2, column: 2}, 4, 2, 40, 20)).toThrow('outside the terminal grid');
});

test('captured PNG dimensions are read only from a valid image header', () => {
  const image = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
  image.write('IHDR', 12, 'ascii');
  image.writeUInt32BE(40, 16);
  image.writeUInt32BE(20, 20);

  expect(readPngDimensions(image)).toEqual({width: 40, height: 20});
  expect(readPngDimensions(image.subarray(0, 23))).toBeNull();
  expect(readPngDimensions(Buffer.alloc(24))).toBeNull();
});

for (const [scenario, override] of [
  ['missing timing', {presentationMs: null}],
  ['empty target', {expectedCells: []}],
  ['partial progress', {visibleChangedCells: [6, 7]}],
  ['missing glyph match', {matchedGlyphCells: [6, 7]}],
  [
    'unverified terminal glyph',
    {
      confirmedGlyphCells: [
        {row: 9, column: 6},
        {row: 9, column: 7}
      ]
    }
  ]
] as const) {
  test(`dashboard rejects ${scenario}`, () => {
    const complete = {
      presentationMs: 120,
      expectedCells: [6, 7, 8],
      visibleChangedCells: [6, 7, 8],
      matchedGlyphCells: [6, 7, 8],
      confirmedGlyphCells: [6, 7, 8].map((column) => ({row: 9, column}))
    };
    const verdict = assessDashboardRaster({...complete, ...override});
    expect(verdict).toMatchObject({
      status: 'incomplete',
      reason: 'Dashboard progress glyphs lack complete raster evidence'
    });
  });
}
