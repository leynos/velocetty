/** @file Exercise real paired raster assessments with deterministic pane, capture and clock ports. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {waitForWorkloadRasterChanges, type CheckpointPorts} from '../replay/four-pane/checkpoints';
import {beforePanes, afterPanes, pixels} from '../testUtils/four-pane-raster';

function interaction(presented: boolean) {
  const banner = {area: {x: 1, y: 2, width: 300, height: 200}, columns: 80, screenWidth: 300};
  return {
    step: 0,
    input: 5,
    key: '1',
    before: {...banner, sliding: false, progressCells: [], hash: 'initial'},
    after: {...banner, sliding: true, progressCells: [6], hash: 'final'},
    attempts: [{elapsed: 40, observed: presented}],
    progressEvidence: {expectedCells: [6], visibleChangedCells: presented ? [6] : []},
    presentationMs: presented ? 40 : null
  };
}

function frames(attempt: number) {
  return beforePanes.map((pane) => Buffer.from(`${pane.uid}-${attempt}`));
}

function runAttempts(samples: (typeof beforePanes)[], {presented = true, captureMs = 0} = {}) {
  let now = 100;
  let attempt = 0;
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
      return sample;
    },
    captureFrames: async () => {
      now += captureMs;
      return frames(attempt);
    },
    captureCells: async (requests) =>
      requests.map(({pane, cells}) => ({
        pane,
        valid: true,
        reason: null,
        cells: cells.map((cell) => ({...cell, pane, before: pixels(false), after: pixels(true)}))
      })),
    retainFirstIncomplete: async () => {}
  };
  return waitForWorkloadRasterChanges(
    {before: beforePanes, beforeFrames: frames(0), response: interaction(presented)},
    ports
  );
}

const pendingTimer = afterPanes.map((pane, index) => (index === 1 ? beforePanes[1] : pane));

test('dashboard alone pending settles on the original observation', async () => {
  const {presentedCheckpoints, rasterAttempts} = await runAttempts([afterPanes], {presented: false});
  expect(rasterAttempts).toEqual([{attempt: 1, elapsedMs: 0, pending: [3], identityFailures: []}]);
  expect(presentedCheckpoints.map(({status}) => status)).toEqual(['verified', 'verified', 'verified', 'incomplete']);
  expect(presentedCheckpoints[3]?.reason).toBe('Dashboard progress glyphs lack complete raster evidence');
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
