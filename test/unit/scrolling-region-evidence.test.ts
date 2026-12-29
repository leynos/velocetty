/** @file Exercise image retention and mismatch triage without a running Electron window. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {buildScrollingRegionTrace} from '../replay/scrolling-region/oracle';
import {measurePicture} from '../replay/scrolling-region/pixels';
import {changedGuards} from '../replay/scrolling-region/checkpoint';
import {
  failureReport,
  writeCycle,
  ReplayMismatch,
  writeEvidenceOrThrowMismatch
} from '../replay/scrolling-region/evidence';

const build = {
  buildRoot: 'candidate',
  requestedRenderer: 'webgl',
  backend: 'webgl',
  xterm: '6.0.0',
  electron: '45.2.1'
} as const;
const png = Buffer.from('captured frame');

test('a stress guard mismatch retains the measured frame and identifies its matching build', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scrolling-cycle-01-'));
  try {
    const setup = {id: 'outer-setup', differences: []};
    await writeEvidenceOrThrowMismatch({checkpoint: setup, png}, dir, build);
    expect(await readFile(path.join(dir, 'outer-setup.png'))).toEqual(png);
    const checkpoint = {id: 'outer-ind', differences: changedGuards({7: 'stale'}, {7: 'initial'})};
    const failure = await writeEvidenceOrThrowMismatch({checkpoint, png}, dir, build).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ReplayMismatch);
    expect(failureReport(failure)).toMatchObject({...build, status: 'unclassified_mismatch'});
    expect(await readFile(path.join(dir, 'outer-ind.png'))).toEqual(png);
    const mismatch = await readFile(path.join(dir, 'mismatch.json'), 'utf8');
    expect(JSON.parse(mismatch)).toEqual({...checkpoint, ...build});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('an infrastructure error has no invented renderer identity', () => {
  expect(failureReport(new Error('launch failed'))).toEqual({
    status: 'infrastructure_failure',
    error: 'Error: launch failed'
  });
});

test('failed measurement preserves the captured PNG and build identity without claiming a regression', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scrolling-blank-'));
  try {
    const error = await measurePicture(buildScrollingRegionTrace()[0], png, async () => ({
      width: 1,
      height: 1,
      rgba: [0, 0, 0, 255]
    })).catch((error: unknown) => error);
    const failure = await writeCycle({captures: [], error}, dir, build).catch((error: unknown) => error);
    expect(failureReport(failure)).toMatchObject({
      ...build,
      status: 'infrastructure_failure',
      error: expect.stringContaining('Cannot measure four text rows')
    });
    expect(await readFile(path.join(dir, 'outer-setup.png'))).toEqual(png);
    expect(await Bun.file(path.join(dir, 'mismatch.json')).exists()).toBe(false);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
