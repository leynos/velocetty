/**
 * @file Check atlas evidence ordering and independent renderer, memory and coverage failures.
 * The reader and writer fakes keep Playwright and disk access outside these tests.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import fc from 'fast-check';
import type {Page} from 'playwright';
import {z} from 'zod';
import {paint} from '../replay/atlas-commands';
import type {AtlasObservation} from '../replay/atlas-observer';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {verifyEnvironment, verifyFallback, verifyState, verifyMemory, rejectStale} from '../replay/atlas-checks';
import {atlasEvidence} from '../replay/atlas-evidence';
import {mountMeasureAndRemoveSamples, verifyCoverage, type Environment} from '../replay/atlas-fonts';
import {readState, snapshot, type AtlasReader} from '../replay/atlas-queries';
import type {Probe} from '../replay/launch';
import {captureAndPersist, runCycles, compareReference} from '../replay/atlas-trial';
import {expectedGlyphs, atlasSweep, glyphCycle, glyphPage} from '../replay/glyphs';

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
  const observed = await captureAndPersist(trial, 'fallback', true);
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
  expect(() => verifyFallback(reference, {...fallback, scale: 2})).toThrow('geometry');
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

test('the default context count follows the actual renderer', async () => {
  const {state} = await snapshot(fixture().reader);
  verifyState(state, 'webgl');
  expect(() => verifyState({...state, contexts: 0}, 'webgl')).toThrow('context');
  for (const actual of ['dom', 'canvas'] as const) {
    verifyState({...state, actual, contexts: 0}, actual);
    expect(() => verifyState({...state, actual}, actual)).toThrow('context');
  }
});

function sample(mono: string) {
  return Object.entries({[mono]: 141, DejaVuSans: 512, DroidSansFallback: 17, NotoColorEmoji: 17}).map(
    ([postScriptName, glyphCount]) => ({
      postScriptName,
      familyName: postScriptName,
      glyphCount,
      isCustomFont: false
    })
  );
}

function environment(): Environment {
  const hashes = {
    DejaVuSans: 'e2e84beccf0484f65e2cd66103936483f231896da30e1733c5dba6fb0a6f332d',
    DejaVuSansMono: '0b6b3306b2a686194c2a540550aea59ccd6ebf80d33717f91571e4210d5293fd',
    'DejaVuSansMono-Bold': '87db641e89f8281a3df50f99eb95dbdf7698cc27d92e9bcce46c603a3c52f7d9',
    'DejaVuSansMono-Oblique': '6b9637a83ccf19296c81b0e9a1c38b42d5b0f19f17f50e7bed2df9b43a805e43',
    DroidSansFallback: '2392015530438bafc48edfc4aee6d9de2387f627a6134d8ab3dfcc99d21c8240',
    NotoColorEmoji: 'b8e25ea68db82f9e4d0aee921f4420be2be39887bd5c893a2ad98710531f9d0c'
  };
  return {
    unicode: '11',
    options: {fontFamily: 'DejaVu Sans Mono', fontSize: 14},
    fonts: sample('DejaVuSansMono'),
    styledFonts: {bold: sample('DejaVuSansMono-Bold'), italic: sample('DejaVuSansMono-Oblique')},
    fontFiles: Object.entries(hashes).map(([postScriptName, sha256]) => ({
      postScriptName,
      sha256,
      file: 'test.ttf',
      charset: '0-10ffff'
    }))
  };
}

test('the environment command uses injected files and mounts each style once in order', async () => {
  const source = environment();
  const calls: string[] = [];
  const measured = await mountMeasureAndRemoveSamples({
    readUnicode: async () => source.unicode,
    readOptions: async () => source.options,
    listFontFiles: async () => {
      calls.push('files');
      return source.fontFiles;
    },
    mountAndRemove: async (style) => {
      calls.push(style);
      return style === 'normal' ? source.fonts : source.styledFonts[style];
    }
  });
  expect(calls).toEqual(['files', 'normal', 'bold', 'italic']);
  expect(measured).toEqual(source);
  verifyEnvironment(measured);
});

test('reject changed Unicode, custom fonts and unpinned terminal font options', () => {
  const source = environment();
  expect(() => verifyEnvironment({...source, unicode: '6'})).toThrow('Unicode');
  for (const override of [{fontSize: 13}, {fontFamily: 'sans-serif'}]) {
    expect(() => verifyEnvironment({...source, options: {...source.options, ...override}})).toThrow('font request');
  }
  source.styledFonts.italic[0] = {...source.styledFonts.italic[0], isCustomFont: true};
  expect(() => verifyEnvironment(source)).toThrow('web font');
});

for (const style of ['bold', 'italic'] as const) {
  test(`reject incorrect ${style} face, absent files and digest changes`, () => {
    const source = environment();
    const name = source.styledFonts[style][0].postScriptName;
    const missing = source.fontFiles.filter((file) => file.postScriptName !== name);
    const changed = source.fontFiles.map((file) =>
      file.postScriptName === name ? {...file, sha256: 'changed'} : file
    );
    for (const fontFiles of [missing, changed])
      expect(() => verifyEnvironment({...source, fontFiles})).toThrow('font file');
    source.styledFonts[style] = sample('DejaVuSansMono');
    expect(() => verifyEnvironment(source)).toThrow('font coverage');
  });
}

// Leave enough room for a 64-code-point range before the surrogate block.
const point = fc.oneof(fc.integer({min: 0, max: 55_231}), fc.integer({min: 57_344, max: 131_071}));
const randomRange = fc.tuple(point, fc.nat({max: 64})).map(([start, width]) => ({start, end: start + width}));

test('hexadecimal singletons and inclusive ranges cover exactly the expected code points', () => {
  fc.assert(
    fc.property(fc.array(randomRange, {maxLength: 8}), fc.array(point, {maxLength: 6}), (generated, extra) => {
      const ranges = [{start: 65, end: 90}, {start: 769, end: 769}, ...generated];
      const charset = ranges
        .map(({start, end}) => (start === end ? start.toString(16) : `${start.toString(16)}-${end.toString(16)}`))
        .join(' ');
      const file = {...environment().fontFiles[0], charset};
      const names = [file.postScriptName];
      const boundaries = ranges.flatMap(({start, end}) => [start, end]);
      for (const points of [boundaries, [...boundaries, ...extra], [1_114_111]]) {
        const covered = points.every((value) => ranges.some(({start, end}) => value >= start && value <= end));
        const check = () => verifyCoverage([file], names, String.fromCodePoint(...points));
        if (covered) check();
        else expect(check).toThrow('Missing glyph');
      }
    }),
    {numRuns: fastCheckRunCount(), seed: 346}
  );
});

function instrumentedPage() {
  const events: string[] = [];
  const page = z
    .custom<Pick<Page, 'evaluate'>>((value) => z.object({evaluate: z.function()}).safeParse(value).success)
    .parse({
      evaluate: async <Input, Output>(operation: (argument: Input) => Output, argument: Input) => {
        events.push('evaluate');
        return operation(argument);
      }
    });
  const term = {
    cols: 100,
    rows: 24,
    buffer: {
      active: {
        cursorX: 3,
        cursorY: 17,
        getLine: (row: number) => ({
          translateToString: () => expectedGlyphs.lines[row],
          getCell: (column: number) => ({getWidth: () => expectedGlyphs.widths[row][column]})
        })
      }
    },
    write: (payload: string, done: () => void) => {
      events.push(`write ${payload}`);
      done();
    }
  };
  const frames: Array<() => void> = [];
  const frame = (done: () => void) => {
    events.push('frame');
    frames.push(done);
  };
  const advance = () => {
    const next = frames.shift();
    if (!next) throw new Error('Missing animation frame');
    next();
  };
  const properties = {__baudProbe: {term}, devicePixelRatio: 1.2, requestAnimationFrame: frame};
  const previous = Object.keys(properties).map((key) => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(globalThis, key)
  }));
  for (const [key, value] of Object.entries(properties))
    Object.defineProperty(globalThis, key, {value, configurable: true});
  const restore = () => {
    for (const {key, descriptor} of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  return {page, events, restore, advance};
}

test('reading the mounted buffer issues a single query with no writes or frame requests', async () => {
  const {page, events, restore} = instrumentedPage();
  try {
    const observation = z
      .custom<AtlasObservation>((value) => z.object({events: z.object({})}).safeParse(value).success)
      .parse({
        events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}
      });
    const state = await readState(page, observation);
    expect(state).toMatchObject(expectedGlyphs);
    expect(events).toEqual(['evaluate']);
  } finally {
    restore();
  }
});

test('one paint sends one payload and waits for two animation frames', async () => {
  const {page, events, restore, advance} = instrumentedPage();
  try {
    const pending = paint(page, 'synthetic').then(() => events.push('settled'));
    await setImmediate();
    expect(events).toEqual(['evaluate', 'write synthetic', 'frame']);
    advance();
    await setImmediate();
    expect(events).toEqual(['evaluate', 'write synthetic', 'frame', 'frame']);
    advance();
    await pending;
    expect(events).toEqual(['evaluate', 'write synthetic', 'frame', 'frame', 'settled']);
  } finally {
    restore();
  }
});

function cycleFixture(removed = 4, returned = 'original', fault = '') {
  const {reader: source, evidence, files} = fixture();
  const calls: string[] = [];
  let index = 0;
  const invalid = (kind: string) => index === 4 && fault === kind;
  const probe = z
    .custom<Probe>(
      (value) =>
        z.object({page: z.object({evaluate: z.function()}), app: z.object({evaluate: z.function()})}).safeParse(value)
          .success
    )
    .parse({
      page: {
        evaluate: async (operation: () => void, data?: string) => {
          if (data === undefined) operation();
          else calls.push(data);
        }
      },
      app: {evaluate: async () => [['Browser', invalid('memory') ? -1 : 50]]},
      rounds: 4,
      actual: 'webgl',
      build: {artifact: {sha256: 'reference'}}
    });
  const reader: AtlasReader = {
    ...source,
    renderer: async () => (invalid('renderer') ? 'dom' : 'webgl'),
    contexts: async () => (invalid('contexts') ? 0 : 1),
    state: async () => {
      const state = await source.state();
      return {...state, events: {...state.events, tracksRemoval: true, removed: index === 0 ? 3 : removed}};
    },
    image: async () => {
      const images = ['original', 'stale'];
      return Buffer.from(images.at(index++) ?? returned);
    }
  };
  return {probe, reader, evidence, files, calls};
}

async function exerciseAtlas(trial: ReturnType<typeof cycleFixture>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  const term = {clearTextureAtlas: () => trial.calls.push('clear')};
  Object.defineProperty(globalThis, '__baudProbe', {configurable: true, value: {term}});
  try {
    await runCycles(trial, environment());
  } finally {
    if (original) Object.defineProperty(globalThis, '__baudProbe', original);
    else Reflect.deleteProperty(globalThis, '__baudProbe');
  }
}

test('natural pressure precedes returns and only odd cycles clear the atlas', async () => {
  const {start, pressure} = glyphCycle();
  const natural = [...pressure, glyphPage(0)];
  const forced = [...pressure, 'clear', glyphPage(0)];
  await fc.assert(
    fc.asyncProperty(fc.integer({min: 0, max: 12}), async (rounds) => {
      const trial = cycleFixture();
      await exerciseAtlas({...trial, probe: {...trial.probe, rounds}});
      const cycles = Array.from({length: Math.max(2, rounds)}, (_, n) => (n % 2 ? forced : natural));
      expect(trial.calls).toEqual([start, ...atlasSweep(), ...cycles.flat()]);
    }),
    {numRuns: fastCheckRunCount(), seed: 346_427}
  );
}, 30_000);

test('reject a changed return image after preserving the observed frame', async () => {
  const trial = cycleFixture(4, 'changed');
  await expect(exerciseAtlas(trial)).rejects.toThrow('Returning page differs');
  expect(trial.files.get('0.png')).toEqual(Buffer.from('changed'));
});

for (const count of [2, 3]) {
  test(`reject non-increasing removal count from 3 to ${count} after the reference`, async () => {
    await expect(exerciseAtlas(cycleFixture(count))).rejects.toThrow('No natural atlas removal');
  });
}

test('a fallback from a different artifact fails before the comparison launch is used', async () => {
  const {probe, evidence, reader} = cycleFixture();
  const {state} = await snapshot(reader);
  const initial = {...state, glyphHash: 'matching'};
  const observation = {before: state, restored: state, fallback: {initial, returned: initial}, artifact: 'other'};
  await expect(compareReference(probe, evidence, observation, evidence)).rejects.toThrow(
    'Missing matching fallback trial'
  );
});

// Image four is the first forced return, after the initial, stale and natural captures.
for (const [fault, reason] of [
  ['renderer', 'Renderer changed'],
  ['contexts', 'Wrong context count'],
  ['memory', 'Invalid process working sets']
]) {
  test(`runCycles rejects invalid ${fault} after persisting the forced cycle`, async () => {
    const trial = cycleFixture(4, 'original', fault);
    await expect(exerciseAtlas(trial)).rejects.toThrow(reason);
    expect(trial.files.get('1.json')).toContain('"forced":true');
    expect(trial.files.has('2.png')).toBe(false);
  });
}
