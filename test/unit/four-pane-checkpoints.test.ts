/** @file Exercise real paired raster assessments with deterministic pane, capture and clock ports. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {waitForWorkloadRasterChanges, type CheckpointPorts} from '../replay/four-pane/checkpoints';
import {retainOnlyIncompleteEvidence, type FirstIncomplete} from '../replay/four-pane/checkpoint-failure-evidence';
import type {GlyphPixelCapture} from '../replay/four-pane/glyph-capture';
import type {CapturedGlyphCell} from '../replay/four-pane/glyph-mask';
import {beforePanes, afterPanes} from '../testUtils/four-pane-raster';

function rgbaGlyph(value: string, alpha: boolean) {
  const width = 8;
  const height = 8;
  const pixels = Buffer.alloc(width * height * 4);
  const seed = value.codePointAt(0) ?? 0;
  for (let bit = 0; bit < 8; bit++) {
    const offset = bit * 4;
    const ink = (seed & (1 << bit)) !== 0;
    pixels.fill(ink && !alpha ? 255 : 0, offset, offset + 3);
    pixels[offset + 3] = ink && alpha ? 255 : 0;
  }
  return pixels.toString('base64');
}

function glyphPixels({row, column, glyph}: {row: number; column: number; glyph: string}): CapturedGlyphCell {
  const width = 8;
  const height = 8;
  return {
    row,
    column,
    glyph,
    width,
    height,
    expected: rgbaGlyph(glyph, true),
    actual: rgbaGlyph(glyph, false)
  };
}

function interaction(presented: boolean) {
  const banner = {
    area: {x: 1, y: 2, width: 300, height: 200},
    columns: 80,
    rows: 24,
    screenWidth: 300,
    screenHeight: 288,
    uid: 'dashboard',
    generation: 1
  };
  const progressCells = [21, 22, 23, 24];
  return {
    step: 0,
    input: 5,
    key: '1',
    before: {...banner, sliding: false, progressCells: [], progressGlyphs: [], hash: 'initial'},
    after: {
      ...banner,
      sliding: true,
      progressCells,
      progressGlyphs: ['▉', '▊', '▋', '▌'].map((glyph, index) => ({column: progressCells[index] ?? 0, glyph})),
      hash: 'final'
    },
    attempts: [{elapsed: 40, observed: presented}],
    progressEvidence: {
      expectedCells: progressCells,
      visibleChangedCells: presented ? progressCells : [],
      matchedGlyphCells: presented ? progressCells : []
    },
    presentationMs: presented ? 40 : null
  };
}

function frames(attempt: number) {
  return beforePanes.map((pane) => Buffer.from(`${pane.uid}-${attempt}`));
}

function dashboardAtProgressRow(states: typeof afterPanes) {
  return states.map((pane, index) => {
    if (index !== 3) return pane;
    const lines = Array.from({length: pane.rows}, (_, row) => {
      if (row === 0) return pane.lines.at(0);
      if (row === 9) return pane.lines.at(1);
    });
    return {...pane, lines};
  });
}

function glyphResult(
  assessment: Parameters<CheckpointPorts['captureGlyphs']>[1][number],
  failure: Readonly<{pane: number; reason: string}> | undefined
): GlyphPixelCapture[] {
  if (assessment.status !== 'ready') return [];
  const {checkpoint} = assessment;
  if (failure?.pane === checkpoint.pane) {
    return [{pane: checkpoint.pane, valid: false, cells: [], frameSha256: null, reason: failure.reason}];
  }
  return [
    {
      pane: checkpoint.pane,
      valid: true,
      reason: null,
      frameSha256: null,
      cells: checkpoint.cells.map(({row, column}) => {
        const glyph = [...checkpoint.witness][column - checkpoint.column];
        if (!glyph) throw new Error('Missing witness glyph in fixture');
        return glyphPixels({row, column, glyph});
      })
    }
  ];
}

function glyphResults(
  checkpoints: Parameters<CheckpointPorts['captureGlyphs']>[1],
  failure: Readonly<{pane: number; reason: string}> | undefined
): GlyphPixelCapture[] {
  return checkpoints.flatMap((checkpoint) => glyphResult(checkpoint, failure));
}

function runAttempts(
  samples: (typeof beforePanes)[],
  {
    presented = true,
    retainEvidence = true,
    captureMs = 0,
    captureFailure
  }: {
    presented?: boolean;
    retainEvidence?: boolean;
    captureMs?: number;
    captureFailure?: Readonly<{pane: number; reason: string}>;
  } = {}
) {
  let now = 100;
  let attempt = 0;
  const retainedFailures: FirstIncomplete[] = [];
  const ports: CheckpointPorts = {
    clock: {
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      }
    },
    sample: async () => {
      const sample = samples.at(attempt++);
      if (!sample) throw new Error('Unexpected extra attempt');
      return dashboardAtProgressRow(sample);
    },
    captureGlyphs: async (_states, checkpoints) => {
      now += captureMs;
      return {frames: frames(attempt), results: glyphResults(checkpoints, captureFailure)};
    }
  };
  const response = interaction(presented);
  return waitForWorkloadRasterChanges({before: beforePanes, beforeFrames: frames(0), response}, ports).then(
    async (result) => {
      if (retainEvidence) {
        await retainOnlyIncompleteEvidence({
          presentedCheckpoints: result.presentedCheckpoints,
          failure: {attempts: result.checkpointAttempts, rasterAttempts: result.rasterAttempts, interaction: response},
          retain: async (failure) => {
            retainedFailures.push(failure);
          }
        });
      }
      return {...result, retainedFailures, sampleCalls: attempt};
    }
  );
}

test('a moving glyph reference failure keeps its reason and retries only to the existing deadline', async () => {
  const reason = 'Buffer marker changed before raster comparison';
  const laterPanes = afterPanes.map((pane, index) => {
    if (index === 0) return {...pane, lines: ['▗▖▝▘']};
    if (index === 1) return {...pane, lines: ['notcurses-demo', '║59══════10.39s═box═════║']};
    if (index === 2) return {...pane, lines: ['BAUD-CHAFA-1-QUAD']};
    return pane;
  });
  const {presentedCheckpoints, rasterAttempts, retainedFailures} = await runAttempts([afterPanes, laterPanes], {
    captureMs: 1300,
    captureFailure: {pane: 0, reason}
  });

  expect(rasterAttempts).toEqual([
    {attempt: 1, elapsedMs: 1300, pending: [0], identityFailures: []},
    {attempt: 2, elapsedMs: 2640, pending: [0], identityFailures: []}
  ]);
  expect(presentedCheckpoints[0]).toMatchObject({status: 'incomplete', reason, attempt: 2});
  expect(presentedCheckpoints.filter(({status}) => status === 'verified').map(({pane}) => pane)).toEqual([1, 2, 3]);
  expect(retainedFailures[0]?.attempts.at(-1)?.evidence[0]).toMatchObject({status: 'incomplete', reason});
});

const pendingTimer = afterPanes.map((pane, index) => (index === 1 ? beforePanes[1] : pane));

test('dashboard alone pending settles on the original observation', async () => {
  const {presentedCheckpoints, rasterAttempts} = await runAttempts([afterPanes], {presented: false});
  expect(rasterAttempts).toEqual([{attempt: 1, elapsedMs: 0, pending: [3], identityFailures: []}]);
  expect(presentedCheckpoints.map(({status}) => status)).toEqual(['verified', 'verified', 'verified', 'incomplete']);
  expect(presentedCheckpoints[3]?.reason).toBe('Dashboard progress glyphs lack complete raster evidence');
});

test('the dashboard requires independent terminal glyph evidence and keeps its capture reason', async () => {
  const reason = 'Buffer marker changed before raster comparison';
  const {presentedCheckpoints, retainedFailures} = await runAttempts([afterPanes], {
    captureFailure: {pane: 3, reason}
  });

  expect(presentedCheckpoints.map(({status}) => status)).toEqual(['verified', 'verified', 'verified', 'incomplete']);
  expect(presentedCheckpoints[3]).toMatchObject({status: 'incomplete', reason});
  expect(retainedFailures[0]?.attempts[0]?.evidence[3]).toMatchObject({status: 'incomplete', reason});
});

test('a retry never starts after the existing raster deadline', async () => {
  const reason = 'Buffer marker changed before raster comparison';
  const samples = Array.from({length: 9}, (_, index) => (index % 2 === 0 ? pendingTimer : afterPanes));
  const {rasterAttempts, sampleCalls, presentedCheckpoints} = await runAttempts(samples, {
    captureMs: 274,
    captureFailure: {pane: 1, reason}
  });

  expect(sampleCalls).toBe(8);
  expect(rasterAttempts.map(({elapsedMs}) => elapsedMs)).toEqual([274, 588, 902, 1216, 1530, 1844, 2158, 2472]);
  expect(presentedCheckpoints[1]).toMatchObject({status: 'incomplete', reason});
});

test('a pending timer retries and retains earlier verified frame pairs', async () => {
  const {presentedCheckpoints, rasterAttempts} = await runAttempts([pendingTimer, afterPanes]);
  expect(rasterAttempts).toEqual([
    {attempt: 1, elapsedMs: 0, pending: [1], identityFailures: []},
    {attempt: 2, elapsedMs: 40, pending: [], identityFailures: []}
  ]);
  for (const [pane, attempt] of [1, 2, 1, 1].entries()) {
    const hash = (index: number) => createHash('sha256').update(`pane-${pane}-${index}`).digest('hex');
    expect(presentedCheckpoints[pane]).toMatchObject({
      pane,
      attempt,
      status: 'verified',
      beforeHash: hash(attempt - 1),
      afterHash: hash(attempt)
    });
  }
});

test('changed dashboard identity stops a pending timer retry and invalidates its presentation', async () => {
  const changed = pendingTimer.map((pane, index) => (index === 3 ? {...pane, uid: 'replacement'} : pane));
  const {presentedCheckpoints, rasterAttempts} = await runAttempts([changed]);
  const reason = 'Terminal UID changed';
  expect(rasterAttempts).toEqual([{attempt: 1, elapsedMs: 0, pending: [1, 3], identityFailures: [{pane: 3, reason}]}]);
  expect(presentedCheckpoints[3]).toMatchObject({pane: 3, status: 'incomplete', reason});
});

for (const captureMs of [2500, 2501]) {
  test(`a pending timer returns incomplete at ${captureMs} ms`, async () => {
    const {presentedCheckpoints, rasterAttempts} = await runAttempts([pendingTimer], {captureMs});
    expect(rasterAttempts).toEqual([{attempt: 1, elapsedMs: captureMs, pending: [1], identityFailures: []}]);
    expect(presentedCheckpoints[1]).toMatchObject({status: 'incomplete', attempt: 1, elapsedMs: captureMs});
  });
}

test('the polling result returns incomplete evidence for its caller to retain', async () => {
  const {presentedCheckpoints, checkpointAttempts, retainedFailures} = await runAttempts([afterPanes], {
    captureFailure: {pane: 0, reason: 'synthetic capture failure'},
    captureMs: 2501,
    retainEvidence: false
  });
  expect(presentedCheckpoints[0]).toMatchObject({status: 'incomplete', reason: 'synthetic capture failure'});
  expect(checkpointAttempts[0]?.evidence[0]).toMatchObject({status: 'incomplete', reason: 'synthetic capture failure'});
  expect(retainedFailures).toEqual([]);
});
