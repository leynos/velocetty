/** @file Prove per-pane raster checks reject swapped, stale, blank, and wrong content. */
import {expect, test} from 'bun:test';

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
  type PaneCheckpoint,
  type RasterCellPixels
} from '../replay/four-pane/presented';

const workloadNames = ['recap', 'Notcurses', 'Chafa', 'dashboard'] as const;

const beforePanes: PaneCheckpointState[] = [
  {uid: 'pane-0', generation: 1, lines: ['▘▗▖▘'], cols: 80, rows: 24, webgl: false, dom: true, canvas: false},
  {
    uid: 'pane-1',
    generation: 2,
    lines: ['notcurses-demo', '║22═══════3.83s═box═════║'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-2',
    generation: 3,
    lines: ['BAUD-CHAFA-2-SEXTANT'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-3',
    generation: 4,
    lines: ['EffectRegistry Demo', 'Status                 '],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  }
];

const afterPanes: PaneCheckpointState[] = [
  {uid: 'pane-0', generation: 1, lines: ['▝▘▗▖'], cols: 80, rows: 24, webgl: false, dom: true, canvas: false},
  {
    uid: 'pane-1',
    generation: 2,
    lines: ['notcurses-demo', '║58══════10.37s═box═════║'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-2',
    generation: 3,
    lines: ['BAUD-CHAFA-0-BRAILLE'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  },
  {
    uid: 'pane-3',
    generation: 4,
    lines: ['EffectRegistry Demo', 'Status               ▉▊▋▌'],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  }
];

function pixels(ink: boolean) {
  const bytes = Buffer.alloc(10 * 10 * 4);
  if (ink) {
    for (let pixel = 0; pixel < 4; pixel++) bytes.fill(255, pixel * 4, pixel * 4 + 4);
  }
  return bytes.toString('base64');
}

function paneAt(panes: readonly PaneCheckpointState[], index: number) {
  const pane = panes.at(index);
  if (!pane) throw new Error(`Missing pane fixture ${index}`);
  return pane;
}

function evidenceFor(checkpoint: PaneCheckpoint) {
  return checkpoint.cells.map(
    (cell): RasterCellPixels => ({
      pane: checkpoint.pane,
      ...cell,
      before: pixels(false),
      after: pixels(true)
    })
  );
}

function assessRasterVariant(pane: number, transform: (cell: RasterCellPixels) => RasterCellPixels) {
  const delta = inspectPaneDelta(paneAt(beforePanes, pane), paneAt(afterPanes, pane), pane);
  if (delta.status !== 'ready') throw new Error('Expected a changing workload witness');
  const evidence = evidenceFor(delta.checkpoint).map((cell) => transform(cell));
  return assessPaneRaster(delta.checkpoint, evidence);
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
    visibleChangedCells: [6, 7, 8]
  });
  expect([...results, dashboard].map(({status}) => status)).toEqual(['verified', 'verified', 'verified', 'verified']);
  expect(() => requireCompletePresentedCheckpoints([...results, dashboard])).not.toThrow();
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
  const wrongPaneEvidence = evidenceFor(correct.checkpoint).map((cell) => ({...cell, pane: 1}));
  expect(assessPaneRaster(correct.checkpoint, wrongPaneEvidence).status).toBe('incomplete');
});

test('stale raster cells do not confirm changed terminal cells', () => {
  const result = assessRasterVariant(2, (cell) => ({...cell, before: pixels(true), after: pixels(true)}));
  expect(result).toMatchObject({
    status: 'incomplete',
    reason: 'Captured raster did not change at a changed buffer cell'
  });
});

test('blank captured cells are incomplete even when their pixels changed', () => {
  const result = assessRasterVariant(1, (cell) => ({...cell, before: pixels(true), after: pixels(false)}));
  expect(result).toMatchObject({status: 'incomplete', reason: 'Changed buffer cell is blank in the captured raster'});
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
