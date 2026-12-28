/** @file Keep replay report construction and evidence storage independent of Electron. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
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
