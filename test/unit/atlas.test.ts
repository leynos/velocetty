/**
 * @file Check atlas evidence ordering and independent renderer, memory and coverage failures.
 * The reader and writer fakes keep Playwright and disk access outside these tests.
 */
import {setupHappyDom} from '../testUtils/happy-dom';
import {installAtlasGlobals} from '../testUtils/atlas-globals';
import {verifyCoverage} from '../replay/atlas-coverage';
import {expect, test} from 'bun:test';
import {setImmediate} from 'node:timers/promises';
import fc from 'fast-check';
import type {Page} from 'playwright';
import {z} from 'zod';
import {paint} from '../replay/atlas-commands';
import type {AtlasObservation} from '../replay/atlas-observer';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {verifyEnvironment, verifyFallback, verifyState, verifyMemory, rejectStale} from '../replay/atlas-checks';
import {mountMeasureAndRemoveSamples} from '../replay/atlas-fonts';
import {captureAndPersist} from '../replay/atlas-capture';
import {atlasReader, readState, readWorkingSets, snapshot, type AtlasReader} from '../replay/atlas-queries';
import {expectedGlyphs} from '../replay/glyphs';
import {atlasEnvironmentFixture, atlasFixture, atlasFontSample} from '../testUtils/atlas-test-fixtures';
import type {Probe} from '../replay/launch';

test('measurement writes nothing and persistence retains failing evidence', async () => {
  const trial = atlasFixture();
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

test('capture persistence reads and saves observations without issuing pane commands', async () => {
  const {reader: source} = atlasFixture();
  const calls: string[] = [];
  const reader: AtlasReader = {
    state: async () => {
      calls.push('read-state');
      return source.state();
    },
    image: async (inactive) => {
      calls.push(`read-image:${inactive}`);
      return source.image(inactive);
    },
    renderer: async (inactive) => {
      calls.push(`read-renderer:${inactive}`);
      return source.renderer(inactive);
    },
    contexts: async () => {
      calls.push('read-contexts');
      return source.contexts();
    }
  };
  const evidence = {
    report: async (name: string) => {
      calls.push(`report:${name}`);
    },
    png: async (name: string) => {
      calls.push(`png:${name}`);
    },
    trace: async () => {}
  };
  await captureAndPersist({reader, evidence}, 'capture');
  expect(calls).toEqual([
    'read-state',
    'read-image:false',
    'read-renderer:false',
    'read-contexts',
    'report:capture',
    'png:capture'
  ]);
});

test('the independent fallback image rejects repeatable corruption and changed geometry', async () => {
  const {state} = await snapshot(atlasFixture().reader, true);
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
  const {state} = await snapshot(atlasFixture().reader);
  verifyState(state, 'webgl');
  expect(() => verifyState({...state, contexts: 0}, 'webgl')).toThrow('context');
  for (const actual of ['dom', 'canvas'] as const) {
    verifyState({...state, actual, contexts: 0}, actual);
    expect(() => verifyState({...state, actual}, actual)).toThrow('context');
  }
});

test('the environment command uses injected files and mounts each style once in order', async () => {
  const source = atlasEnvironmentFixture();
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
  const source = atlasEnvironmentFixture();
  expect(() => verifyEnvironment({...source, unicode: '6'})).toThrow('Unicode');
  for (const override of [{fontSize: 13}, {fontFamily: 'sans-serif'}]) {
    expect(() => verifyEnvironment({...source, options: {...source.options, ...override}})).toThrow('font request');
  }
  source.styledFonts.italic[0] = {...source.styledFonts.italic[0], isCustomFont: true};
  expect(() => verifyEnvironment(source)).toThrow('web font');
});

for (const style of ['bold', 'italic'] as const) {
  test(`reject incorrect ${style} face, absent files and digest changes`, () => {
    const source = atlasEnvironmentFixture();
    const name = source.styledFonts[style][0].postScriptName;
    const missing = source.fontFiles.filter((file) => file.postScriptName !== name);
    const changed = source.fontFiles.map((file) =>
      file.postScriptName === name ? {...file, sha256: 'changed'} : file
    );
    for (const fontFiles of [missing, changed])
      expect(() => verifyEnvironment({...source, fontFiles})).toThrow('font file');
    source.styledFonts[style] = atlasFontSample('DejaVuSansMono');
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
      const file = {...atlasEnvironmentFixture().fontFiles[0], charset};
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
  const commands: string[] = [];
  const screen = {screenshot: async () => Buffer.from('pane')};
  const page = z
    .custom<Page>((value) => z.object({evaluate: z.function(), locator: z.function()}).safeParse(value).success)
    .parse({
      locator: () => ({locator: () => screen, count: async () => 1}),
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
      commands.push(`write ${payload}`);
      done();
    },
    clearTextureAtlas: () => commands.push('clear'),
    loadAddon: () => commands.push('renderer addon'),
    resize: (cols: number, rows: number) => commands.push(`resize ${cols} ${rows}`)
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
  const restore = installAtlasGlobals(Object.freeze(term), {devicePixelRatio: 1.2, requestAnimationFrame: frame});
  return {page, events, commands, restore, advance};
}

test('reading the mounted buffer issues a single query with no writes or frame requests', async () => {
  const {page, events, commands, restore} = instrumentedPage();
  try {
    const observation = z
      .custom<AtlasObservation>(
        (value) => z.object({evaluate: z.function(), dispose: z.function()}).safeParse(value).success
      )
      .parse({
        evaluate: async <Output>(operation: (state: {events: object}) => Output) =>
          operation({events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}}),
        dispose: async () => {}
      });
    const state = await readState(page, observation);
    expect(state).toMatchObject(expectedGlyphs);
    expect(events).toEqual(['evaluate']);
    expect(commands).toEqual([]);
  } finally {
    restore();
  }
});

test('atlas snapshot, state, and working-set queries issue no commands or evidence writes', async () => {
  const restoreDom = await setupHappyDom();

  const {page, events, commands, restore} = instrumentedPage();
  const app = z
    .custom<Pick<Probe['app'], 'evaluate'>>((value) => z.object({evaluate: z.function()}).safeParse(value).success)
    .parse({
      evaluate: async <Output>(
        operation: (argument: {
          app: {getAppMetrics: () => {type: string; memory: {workingSetSize: number}}[]};
        }) => Output
      ) => {
        events.push('working-sets');
        return operation({app: {getAppMetrics: () => [{type: 'Browser', memory: {workingSetSize: 42}}]}});
      }
    });
  const observation = z
    .custom<AtlasObservation>(
      (value) => z.object({evaluate: z.function(), dispose: z.function()}).safeParse(value).success
    )
    .parse({
      evaluate: async <Output>(operation: (state: {events: object}) => Output) =>
        operation({events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}}),
      dispose: async () => {}
    });
  try {
    const reader = atlasReader(page, observation);
    const {state, png} = await snapshot(reader);
    expect(png).toEqual(Buffer.from('pane'));
    expect(state).toMatchObject({actual: 'dom', contexts: 0});
    const workingSets = await readWorkingSets(app);
    expect(state).toMatchObject(expectedGlyphs);
    expect(workingSets).toEqual([['Browser', 42]]);
    expect(events).toEqual(['evaluate', 'evaluate', 'evaluate', 'working-sets']);
    expect(commands).toEqual([]);
  } finally {
    restore();
    restoreDom();
  }
});

test('one paint sends one payload and waits for two animation frames', async () => {
  const {page, events, commands, restore, advance} = instrumentedPage();
  try {
    const pending = paint(page, 'synthetic').then(() => events.push('settled'));
    await setImmediate();
    expect(events).toEqual(['evaluate', 'frame']);
    expect(commands).toEqual(['write synthetic']);
    advance();
    await setImmediate();
    expect(events).toEqual(['evaluate', 'frame', 'frame']);
    expect(commands).toEqual(['write synthetic']);
    advance();
    await pending;
    expect(events).toEqual(['evaluate', 'frame', 'frame', 'settled']);
    expect(commands).toEqual(['write synthetic']);
  } finally {
    restore();
  }
});
