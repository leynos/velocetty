/** @file Verify the packaged filmstrip observations against their archived screenshots. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {expect, test} from 'bun:test';
import {builds, trials} from '../../docs/evidence/synchronized-filmstrip/observations.json';
import {verifyPair} from '../replay/filmstrip';

function checkFrames(frames: (typeof trials)[number]['sync']) {
  expect(frames.map((frame) => frame.text)).toEqual(['STABLE A', '', 'READY ', 'READY é B']);
  for (const {hash} of frames) {
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    const file = new URL(`../../docs/evidence/synchronized-filmstrip/${hash}.png`, import.meta.url);
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(hash);
  }
}

test('every archived pair is reproducible from its recorded image hashes', () => {
  const seen = new Set<string>();
  for (const trial of trials) {
    const {revision, actual, mode, control, sync} = trial;
    seen.add(`${revision}-${actual}-${mode}`);
    checkFrames(control);
    checkFrames(sync);
    expect(verifyPair(control, sync, revision === '6.0').exposed).toBe(revision !== '6.0');
    expect(trial.syncFinalObservation.stableBeforeDeadline).toBe(true);
  }
  expect(trials).toHaveLength(21);
  for (const build of Object.keys(builds)) {
    for (const mode of ['initial', 'resize', 'restored']) expect(seen.has(`${build}-${mode}`)).toBe(true);
  }
});
