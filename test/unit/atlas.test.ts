/**
 * @file Check atlas evidence ordering and independent renderer, memory and coverage failures.
 * The reader and writer fakes keep Playwright and disk access outside these tests.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {verifyFallback, verifyState, verifyMemory, rejectStale} from '../replay/atlas-checks';
import {atlasEvidence} from '../replay/atlas-evidence';
import {verifyCoverage} from '../replay/atlas-fonts';
import {snapshot, type AtlasReader} from '../replay/atlas-queries';
import {record} from '../replay/atlas-trial';
import {expectedGlyphs} from '../replay/glyphs';

function fixture() {
  const files = new Map<string, Buffer | string>();
  const evidence = atlasEvidence('reports', {
    binary: async (name, bytes) => {
      files.set(path.basename(name), bytes);
    },
    text: async (name, content) => {
      files.set(path.basename(name), content);
    }
  });
  const reader: AtlasReader = {
    state: async () => ({
      ...expectedGlyphs,
      cols: 104,
      rows: 22,
      scale: 1.2,
      events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}
    }),
    image: async (inactive) => Buffer.from(inactive ? 'split' : 'original'),
    renderer: async (inactive) => (inactive ? 'canvas' : 'webgl'),
    contexts: async () => 1
  };
  return {files, evidence, reader};
}

test('measurement writes nothing and persistence retains failing evidence', async () => {
  const trial = fixture();
  const {png, state} = await snapshot(trial.reader, true);
  expect(trial.files.size).toBe(0);
  const observed = await record(trial, 'fallback', true);
  expect(() => verifyState(observed, 'webgl')).toThrow('Renderer changed');
  expect([...trial.files.keys()]).toEqual(['fallback.json', 'fallback.png']);
  expect(trial.files.get('fallback.json')).toBe(JSON.stringify(state));
  expect(trial.files.get('fallback.png')).toEqual(png);
  await trial.evidence.trace('cycle', Buffer.from('trace'));
  expect(trial.files.get('cycle.ansi')).toEqual(Buffer.from('trace'));
});

test('the independent fallback image rejects repeatable corruption and changed geometry', async () => {
  const {state} = await snapshot(fixture().reader, true);
  const reference = {...state, contexts: 0, glyphHash: 'expected'};
  const fallback = {...state, glyphHash: 'expected'};
  verifyFallback(reference, fallback);
  expect(() => verifyFallback(reference, {...fallback, glyphHash: 'wrong'})).toThrow('Returning page');
  expect(() => verifyFallback(reference, {...fallback, rows: 18})).toThrow('geometry');
  expect(() => verifyFallback(reference, {...fallback, cols: 103})).toThrow('width');
  expect(() => verifyFallback(reference, {...fallback, contexts: 0})).toThrow('context');
  expect(() => verifyState({...state, rows: 17}, 'canvas', 1)).toThrow('grid');
  expect(() => rejectStale(state, state.hash)).toThrow();
  rejectStale(state, 'different');
});

test('memory samples require non-negative sizes and a positive total', () => {
  verifyMemory([
    ['Browser', 72],
    ['GPU', 0]
  ]);
  expect(() => verifyMemory([])).toThrow('working sets');
  for (const size of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    expect(() => verifyMemory([['Browser', size]])).toThrow('working sets');
});

test('coverage rejects missing code points, changed file identities and ambiguous faces', () => {
  const file = {
    postScriptName: 'DejaVuSansMono',
    file: 'face.ttf',
    charset: '41-5a 301',
    sha256: '0b6b3306b2a686194c2a540550aea59ccd6ebf80d33717f91571e4210d5293fd'
  };
  const names = [file.postScriptName];
  verifyCoverage([file], names, 'AZ\u0301');
  expect(() => verifyCoverage([file], names, 'AZ🌐')).toThrow('Missing glyph');
  expect(() => verifyCoverage([{...file, sha256: 'different'}], names, 'A')).toThrow('font file');
  expect(() => verifyCoverage([file, file], names, 'A')).toThrow('font file');
});
