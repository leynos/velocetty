/** @file Guard the separation of startup verdicts, retained captures and final assertions. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {terminalIdentityFailure} from '../replay/four-pane/presented';
import {sampleEvidence} from '../replay/four-pane/sample-evidence';
import {missingGlyphEvidence, type SelectedGlyphEvidence} from '../replay/four-pane/selected-glyph';
import {assessStartup, assertStartup} from '../replay/four-pane/startup-checkpoint';
import {beforePanes} from '../testUtils/four-pane-raster';

const state = beforePanes.map((pane, index) => ({...pane, lines: [`PANE-${index}-OK`]}));
const captured = state.map(
  ({uid, generation}, pane): SelectedGlyphEvidence => ({
    ...missingGlyphEvidence({pane, reason: 'unused'}),
    uid,
    generation,
    status: 'verified',
    reason: null
  })
);

test('state and raster failures are available before startup assertions', () => {
  const readings = {state, contexts: 2, captured, baseline: state};
  expect(() => assertStartup(assessStartup(readings))).not.toThrow();
  const missing = assessStartup({...readings, state: beforePanes});
  expect(missing.glyphs).toEqual(captured);
  expect(() => assertStartup(missing)).toThrow('Lost sentinel: 0');
  const excessive = assessStartup({...readings, contexts: 3});
  expect(() => assertStartup(excessive)).toThrow('Unexpected pane or context count');
  const failure = assessStartup({...readings, captured: captured.map((item) => ({...item, generation: 9}))});
  expect(failure.glyphs[0]).toMatchObject({reason: 'Terminal generation changed during restore', status: 'incomplete'});
  expect(() => assertStartup(failure)).toThrow('Selected marker raster incomplete');
});

test('two unregistered mounts cannot be mistaken for the same terminal', () => {
  const unknown = state.map((item) => ({...item, generation: -1}));
  for (const item of unknown) expect(terminalIdentityFailure(item, item)).toBe('Terminal generation changed');
  const result = assessStartup({
    state: unknown,
    contexts: 2,
    baseline: unknown,
    captured: captured.map((item) => ({...item, generation: -1}))
  });
  expect(() => assertStartup(result)).toThrow('Terminal generation changed during restore');
});

test('the evidence adapter writes each original crop and returns its digest in pane order', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'four-pane-startup-'));
  try {
    const images = state.map(({uid}) => Buffer.from(uid));
    const hashes = await sampleEvidence(directory).writeCaptureEvidence('restored', images);
    for (const [index, image] of images.entries()) {
      expect(await readFile(path.join(directory, `restored-${index}.png`))).toEqual(image);
      expect(hashes[index]).toBe(createHash('sha256').update(image).digest('hex'));
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
