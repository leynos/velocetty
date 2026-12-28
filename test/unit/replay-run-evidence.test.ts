/**
 * @file Keep replay report construction and evidence storage independent of Electron.
 * The injected writer is the runner's persistent record. Temporary directories exercise its JSON and image retention contract.
 */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ReplayMismatch} from '../replay/compare';
import {buildVisibleReport, replayEvidence} from '../replay/run-evidence';

test('visible report builder combines recorded values without a browser or CDP session', () => {
  const report = {samples: [{id: 'cleanup', picture: 'hash'}], fixture: {size: 42}};
  const platformFonts = ['DejaVu Sans Mono'];
  const controls = {corrupted: {cells: true}, stale: {picture: true}};

  expect(buildVisibleReport(report, platformFonts, controls)).toEqual({
    ...report,
    platformFonts,
    controls
  });
});

test('evidence adapter preserves report, progress, soak and failure formats', async () => {
  const destination = await mkdtemp(path.join(tmpdir(), 'replay-evidence-'));
  const evidence = replayEvidence(destination);
  const load = async (name: string) => JSON.parse(await readFile(path.join(destination, name), 'utf8'));
  try {
    await evidence.prepare();
    await evidence.checkpoint({id: 'cleanup', stage: 'capture'});
    await evidence.visualEnvironment({scale: 1});
    await evidence.startSoak();
    expect(await load('soak.json')).toEqual([]);
    await evidence.soak([{elapsed: 12}]);
    await evidence.visibleReport({samples: [{id: 'cleanup'}]});
    await evidence.failure('hidden', {sha256: 'fixture'}, new Error('capture failed'));

    expect(await load('checkpoint-in-progress.json')).toEqual({id: 'cleanup', stage: 'capture'});
    expect(await load('visual-environment.json')).toEqual({scale: 1});
    expect(await load('soak.json')).toEqual([{elapsed: 12}]);
    expect(await load('report.json')).toEqual({samples: [{id: 'cleanup'}]});
    expect(await load('failure.json')).toEqual({
      message: 'capture failed',
      mode: 'hidden',
      fixture: {sha256: 'fixture'}
    });
  } finally {
    await rm(destination, {recursive: true, force: true});
  }
});

test('failure reports bound large messages and hide non-error values', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'replay-message-'));
  try {
    const evidence = replayEvidence(dir);
    const file = Bun.file(path.join(dir, 'failure.json'));
    await evidence.failure(undefined, {}, new Error('x'.repeat(1200)));
    expect(await file.json()).toMatchObject({message: 'x'.repeat(1000)});
    await evidence.failure(undefined, {}, 'private detail');
    expect(await file.json()).toMatchObject({message: 'Unknown replay failure'});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

for (const delayed of [true, false]) {
  test(`sample persists a delayed first frame only when delayed=${delayed}`, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'replay-frame-'));
    try {
      const frame = {first: Buffer.from('first'), latest: Buffer.from('latest'), picture: 'hash', attempts: 2, delayed};
      const samples = [{id: 'stage', delayed}];
      await replayEvidence(dir).sample('stage', frame, samples);
      const first = Bun.file(path.join(dir, 'stage-first.png'));
      expect(await first.exists()).toBe(delayed);
      if (delayed) expect(await first.text()).toBe('first');
      expect(await readFile(path.join(dir, 'stage.png'))).toEqual(frame.latest);
      expect(await Bun.file(path.join(dir, 'samples.json')).json()).toEqual(samples);
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  });
}

test('a failed evidence write preserves the recovery mismatch and both bounded diagnostics', async () => {
  const destination = await mkdtemp(path.join(tmpdir(), 'replay-aggregate-'));
  const expected = {cells: 'stable', picture: 'fresh'};
  const actual = {...expected, picture: 'stale'};
  const difference = {cells: false, picture: true};
  const recovery = new ReplayMismatch('cleanup', expected, actual, difference);
  const write = new Error('w'.repeat(1200));
  try {
    const failure = new AggregateError([recovery, write], 'recovery failed', {cause: recovery});
    await replayEvidence(destination).failure('hidden', {}, failure);
    const report = JSON.parse(await readFile(path.join(destination, 'failure.json'), 'utf8'));
    expect(report.errors).toEqual([recovery.message, 'w'.repeat(1000)]);
    expect(report.mismatch).toMatchObject({checkpoint: 'cleanup', expected, actual, difference});
  } finally {
    await rm(destination, {recursive: true, force: true});
  }
});
