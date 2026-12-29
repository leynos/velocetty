/** @file Guard failure-only persistence of pane checkpoint retry evidence. */
import assert from 'node:assert/strict';
import {expect, mock, test} from 'bun:test';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  createFailureRecorder,
  retainOnlyIncompleteEvidence,
  type FirstIncomplete
} from '../replay/four-pane/checkpoint-failure-evidence';
import type {PaneCheckpointState} from '../replay/four-pane/presented';
import {sampleEvidence} from '../replay/four-pane/sample-evidence';

function paneState(pane: number, generation: number): PaneCheckpointState {
  return {
    uid: `pane-${pane}`,
    generation,
    lines: [`state-${pane}-${generation}`],
    cols: 80,
    rows: 24,
    webgl: false,
    dom: true,
    canvas: false
  };
}

function failureAttempt(label: string, attempt: number) {
  const beforeState = Array.from({length: 4}, (_, pane) => paneState(pane, attempt * 10 + pane));
  const afterState = beforeState.map((pane) => ({...pane, lines: [`after-${label}-${pane.uid}`]}));
  const beforeFrames = beforeState.map((_, pane) => Buffer.from(`${label}-${attempt}-${pane}-before`));
  const afterFrames = beforeState.map((_, pane) => Buffer.from(`${label}-${attempt}-${pane}-after`));
  const evidence = beforeState.map((pane, index) => ({
    pane: index,
    workload: (['recap', 'Notcurses', 'Chafa', 'dashboard'] as const)[index] ?? 'recap',
    status: index === 1 ? ('incomplete' as const) : ('verified' as const),
    marker: `marker-${index}`,
    expectedCells: [{row: 1, column: index + 2}],
    confirmedCells: index === 1 ? [] : [{row: 1, column: index + 2}],
    reason: index === 1 ? 'No changing timer pixels' : null,
    attempt,
    elapsedMs: attempt * 40,
    beforeUid: pane.uid,
    afterUid: pane.uid,
    beforeGeneration: pane.generation,
    afterGeneration: pane.generation,
    beforeHash: `${label}-${attempt}-${index}-before-hash`,
    afterHash: `${label}-${attempt}-${index}-after-hash`
  }));
  return {attempt, elapsedMs: attempt * 40, beforeState, afterState, beforeFrames, afterFrames, evidence};
}

function failure(label: string, attempts: number): FirstIncomplete {
  return {
    attempts: Array.from({length: attempts}, (_, index) => failureAttempt(label, index + 1)),
    rasterAttempts: Array.from({length: attempts}, (_, index) => ({
      attempt: index + 1,
      elapsedMs: (index + 1) * 40,
      pending: [1],
      identityFailures: []
    })),
    interaction: {
      step: 3,
      input: 5,
      key: '1',
      before: {
        area: {x: 1, y: 2, width: 300, height: 200},
        columns: 80,
        rows: 24,
        screenWidth: 300,
        screenHeight: 288,
        uid: 'dashboard',
        generation: 1,
        sliding: false,
        progressCells: [],
        progressGlyphs: [],
        hash: `${label}-before`
      },
      after: {
        area: {x: 1, y: 2, width: 300, height: 200},
        columns: 80,
        rows: 24,
        screenWidth: 300,
        screenHeight: 288,
        uid: 'dashboard',
        generation: 1,
        sliding: true,
        progressCells: [12],
        progressGlyphs: [{column: 12, glyph: '▉'}],
        hash: `${label}-after`
      },
      attempts: [{elapsed: 40, observed: false}],
      progressEvidence: {expectedCells: [12], visibleChangedCells: [], matchedGlyphCells: []},
      presentationMs: null
    }
  };
}

async function withTemporaryDirectory(run: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(path.join(tmpdir(), 'velocetty-checkpoint-failure-'));
  try {
    await run(folder);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
}

test('successful retries do not invoke the failure evidence writer', async () => {
  const retained: FirstIncomplete[] = [];
  const complete = failure('complete', 1);
  const presentedCheckpoints = complete.attempts
    .at(0)
    ?.evidence.map((item) => ({...item, status: 'verified' as const}));
  if (!presentedCheckpoints) throw new Error('Missing checkpoint fixture');

  await retainOnlyIncompleteEvidence({
    presentedCheckpoints,
    failure: complete,
    retain: async (value) => {
      retained.push(value);
    }
  });

  expect(retained).toEqual([]);
});

test('an unresolved pane checkpoint passes its retry history to the evidence writer', async () => {
  const retained = mock(async (_input: FirstIncomplete) => {});
  const incomplete = failure('incomplete', 2);
  const presentedCheckpoints = incomplete.attempts.at(1)?.evidence;
  if (!presentedCheckpoints) throw new Error('Missing checkpoint fixture');

  await retainOnlyIncompleteEvidence({presentedCheckpoints, failure: incomplete, retain: retained});

  expect(retained).toHaveBeenCalledWith(incomplete);
});

test('the run-scoped recorder writes every retry frame and state for only its first failure', async () => {
  await withTemporaryDirectory(async (folder) => {
    const recorder = createFailureRecorder(sampleEvidence(folder));
    const first = failure('first', 2);
    const later = failure('later', 1);

    await recorder(first);
    await recorder(later);

    const evidenceFolder = path.join(folder, 'first-incomplete-checkpoint');
    const files = await readdir(evidenceFolder);
    const metadata = JSON.parse(await readFile(path.join(evidenceFolder, 'metadata.json'), 'utf8'));
    expect(metadata).toMatchObject({
      schemaVersion: 3,
      dashboardCapture: {
        pane: 3,
        source: 'input',
        before: '../input-3-before.png',
        after: '../input-3-after.png',
        progressEvidence: {expectedCells: [12], visibleChangedCells: [], matchedGlyphCells: []}
      },
      interaction: {key: '1', presentationMs: null}
    });
    expect(metadata.attempts).toHaveLength(2);
    expect(metadata.attempts[0].beforeState).toHaveLength(4);
    expect(metadata.attempts[1].afterState[1].lines).toEqual(['after-first-pane-1']);
    expect(metadata.attempts[1].frames).toHaveLength(4);
    expect(files).toHaveLength(17);
    const retry = first.attempts.at(1);
    const beforeDashboard = retry?.beforeFrames.at(3);
    const afterDashboard = retry?.afterFrames.at(3);
    if (!beforeDashboard || !afterDashboard) throw new Error('Missing dashboard frame fixture');
    expect(await readFile(path.join(evidenceFolder, 'attempt-002-pane-3-before.png'), 'base64')).toBe(
      beforeDashboard.toString('base64')
    );
    expect(await readFile(path.join(evidenceFolder, 'attempt-002-pane-3-after.png'), 'base64')).toBe(
      afterDashboard.toString('base64')
    );
    expect(metadata.attempts[0].evidence[1].reason).toBe('No changing timer pixels');
    expect(metadata.rasterAttempts.map(({attempt}: {attempt: number}) => attempt)).toEqual([1, 2]);
  });
});

test('missing frames preserve attribution and later complete attempts', async () => {
  await withTemporaryDirectory(async (folder) => {
    const input = failure('partial', 3);
    const [empty, partial, complete] = input.attempts;
    assert.ok(empty);
    assert.ok(partial);
    assert.ok(complete);
    await createFailureRecorder(sampleEvidence(folder))({
      ...input,
      attempts: [
        {...empty, beforeFrames: [], afterFrames: []},
        {...partial, beforeFrames: partial.beforeFrames.slice(0, 1), afterFrames: []},
        complete
      ]
    });
    const directory = path.join(folder, 'first-incomplete-checkpoint');
    const report = JSON.parse(await readFile(path.join(directory, 'metadata.json'), 'utf8'));
    expect(report.schemaVersion).toBe(3);
    expect(report.attempts).toHaveLength(3);
    expect(report.attempts[0].frames).toEqual([0, 1, 2, 3].map((pane) => ({pane, before: null, after: null})));
    expect(report.attempts[1].frames[0]).toEqual({pane: 0, before: 'attempt-002-pane-0-before.png', after: null});
    expect(report.attempts[2].frames[3].after).toBe('attempt-003-pane-3-after.png');
    expect(report.attempts[0].evidence).toEqual(empty.evidence);
    expect(await readdir(directory)).toHaveLength(10);
  });
});
