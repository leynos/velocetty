/**
 * @file Unit tests for atlas crop and subscription callbacks using browser fakes.
 * Counts are observed through the same handle that the live trial disposes.
 */
import {installAtlasGlobals} from '../testUtils/atlas-globals';
import {expect, test} from 'bun:test';
import type {Rectangle} from 'electron';
import type {Page, ElectronApplication} from 'playwright';
import {z} from 'zod';
import {
  AtlasObserverError,
  readAtlasEventSnapshot,
  stopObserving,
  subscribeAtlasEvents
} from '../replay/atlas-observer';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {digest} from '../replay/digest';
import {atlasControlDigest} from '../testUtils/atlas-digest-controls';
import {atlasWindow} from '../testUtils/atlas-window';
import {fallbackReferenceRenderer} from '../replay/atlas-fallback';
import {turnover} from '../replay/atlas-trial';
import {compareReference} from '../replay/atlas-reference';
import {glyphCycle, glyphPage} from '../replay/glyphs';
import {cropGlyphs, inactiveRenderer} from '../replay/atlas-queries';

test('selects a reference for the measured fallback within each xterm generation', () => {
  expect(fallbackReferenceRenderer('5.3', 'canvas')).toBe('canvas');
  expect(fallbackReferenceRenderer('5.5', 'canvas')).toBe('canvas');
  expect(fallbackReferenceRenderer('5.5', 'dom')).toBe('dom');
  expect(fallbackReferenceRenderer('6.0', 'dom')).toBe('dom');
  expect(() => fallbackReferenceRenderer('5.3', 'dom')).toThrow('must be canvas');
  expect(() => fallbackReferenceRenderer('6.0', 'canvas')).toThrow('must be dom');
  expect(() => fallbackReferenceRenderer('5.5', 'webgl')).toThrow('must be Canvas or DOM');
});

function cropApp(width: number, height: number) {
  const crops: Rectangle[] = [];
  const nativeImage = {
    createFromBuffer: (bytes: Buffer) => {
      expect(bytes).toEqual(Buffer.from('screen'));
      return {
        getSize: () => ({width, height}),
        crop: (rect: Rectangle) => {
          crops.push(rect);
          return {toPNG: () => Buffer.from(JSON.stringify(rect))};
        }
      };
    }
  };
  const app = z
    .custom<Pick<ElectronApplication, 'evaluate'>>(
      (value) => z.object({evaluate: z.function()}).safeParse(value).success
    )
    .parse({
      evaluate: async <Input, Output>(
        operation: (electron: {nativeImage: typeof nativeImage}, arg: Input) => Output,
        arg: Input
      ) => operation({nativeImage}, arg)
    });
  return {crops, app};
}

for (const [width, columns, expected] of [
  [1044, 100, 600],
  [1055, 100, 660],
  [599, 55, 599]
]) {
  test(`crop 60 rounded cells at full height from ${width} pixels and ${columns} columns`, async () => {
    const {app, crops} = cropApp(width, 471);
    expect(await cropGlyphs(app, Buffer.from('screen'), columns)).toEqual(
      Buffer.from(JSON.stringify({x: 0, y: 0, width: expected, height: 471}))
    );
    expect(crops).toEqual([{x: 0, y: 0, width: expected, height: 471}]);
  });
}

function eventSource() {
  const listeners = new Set<() => void>();
  let disposed = 0;
  return {
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return {
        dispose: () => {
          disposed++;
          listeners.delete(fn);
        }
      };
    },
    fire: () => {
      for (const listener of listeners) listener();
    },
    disposals: () => disposed
  };
}

function observerPage() {
  let disposed = 0;
  const page = z
    .custom<Pick<Page, 'evaluateHandle'>>((value) => z.object({evaluateHandle: z.function()}).safeParse(value).success)
    .parse({
      evaluateHandle: async <Input, Output>(read: (arg: Input) => Output, arg: Input) => {
        const state = read(arg);
        return {
          evaluate: async <U>(action: (value: Output) => U) => action(state),
          dispose: async () => {
            disposed++;
          }
        };
      }
    });
  return {page, disposals: () => disposed};
}

test('detect runtime removal events despite the legacy 5.3 declaration gap', async () => {
  const changed = eventSource();
  const added = eventSource();
  const removed = eventSource();
  const addon = {
    onChangeTextureAtlas: changed.subscribe,
    onAddTextureAtlasCanvas: added.subscribe,
    onRemoveTextureAtlasCanvas: removed.subscribe
  };
  const term = {_addonManager: {_addons: [{instance: {}}, {instance: addon}]}};
  const restore = installAtlasGlobals(term);
  try {
    const browser = observerPage();
    const handle = await subscribeAtlasEvents(browser.page, 'webgl');
    expect(await readAtlasEventSnapshot(handle)).toEqual({
      changed: 0,
      added: 0,
      removed: 0,
      tracksRemoval: true,
      observable: true
    });
    changed.fire();
    added.fire();
    added.fire();
    for (let i = 0; i < 3; i++) removed.fire();
    expect(await readAtlasEventSnapshot(handle)).toEqual({
      changed: 1,
      added: 2,
      removed: 3,
      tracksRemoval: true,
      observable: true
    });
    await stopObserving(handle);
    for (const source of [changed, added, removed]) {
      expect(source.disposals()).toBe(1);
      source.fire();
    }
    expect(await readAtlasEventSnapshot(handle)).toMatchObject({changed: 1, added: 2, removed: 3});
    expect(browser.disposals()).toBe(1);
  } finally {
    restore();
  }
});

test('WebGL without runtime removal events stays observable through atlas changes', async () => {
  const changed = eventSource();
  const restore = installAtlasGlobals({
    _addonManager: {_addons: [{instance: {onChangeTextureAtlas: changed.subscribe}}]}
  });
  try {
    const browser = observerPage();
    const handle = await subscribeAtlasEvents(browser.page, 'webgl');
    expect(await readAtlasEventSnapshot(handle)).toEqual({
      changed: 0,
      added: 0,
      removed: 0,
      tracksRemoval: false,
      observable: true
    });
    changed.fire();
    expect(await readAtlasEventSnapshot(handle)).toMatchObject({changed: 1, tracksRemoval: false});
    await stopObserving(handle);
    expect(changed.disposals()).toBe(1);
  } finally {
    restore();
  }
});

test('WebGL requires an atlas change event and reports its absence with a typed code', async () => {
  const restore = installAtlasGlobals({
    _addonManager: {
      _addons: [{instance: {onRemoveTextureAtlasCanvas: () => ({dispose() {}})}}]
    }
  });
  try {
    const browser = observerPage();
    const failure = await subscribeAtlasEvents(browser.page, 'webgl').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AtlasObserverError);
    expect(failure).toMatchObject({code: 'missing-atlas-change-event'});
    expect(browser.disposals()).toBe(1);
  } finally {
    restore();
  }
});

test('WebGL without an atlas add-on reports its absence with a typed code', async () => {
  const restore = installAtlasGlobals({});
  try {
    const browser = observerPage();
    await expect(subscribeAtlasEvents(browser.page, 'webgl')).rejects.toMatchObject({
      name: 'AtlasObserverError',
      code: 'missing-webgl-addon'
    });
    expect(browser.disposals()).toBe(1);
  } finally {
    restore();
  }
});

for (const renderer of ['dom', 'canvas']) {
  test(`${renderer} observation needs no WebGL atlas events`, async () => {
    const restore = installAtlasGlobals({});
    try {
      const browser = observerPage();
      const handle = await subscribeAtlasEvents(browser.page, renderer);
      expect(await readAtlasEventSnapshot(handle)).toEqual({
        changed: 0,
        added: 0,
        removed: 0,
        tracksRemoval: false,
        observable: false
      });
      await stopObserving(handle);
    } finally {
      restore();
    }
  });
}

test('generated crops retain full height and clamp sixty rounded cells to the screen', async () => {
  const inputs = fc.record({
    height: fc.integer({min: 1, max: 8192}),
    cell: fc.integer({min: 2, max: 48}),
    fraction: fc.integer({min: 0, max: 99}),
    narrow: fc.integer({min: 1, max: 39}),
    wide: fc.integer({min: 100, max: 400})
  });
  await fc.assert(
    fc.asyncProperty(inputs, async ({height, cell, fraction, narrow, wide}) => {
      for (const columns of [narrow, wide]) {
        const width = cell * columns + Math.floor((columns * fraction) / 100);
        const {app, crops} = cropApp(width, height);
        await cropGlyphs(app, Buffer.from('screen'), columns);
        const rounded = cell + Number((width - cell * columns) * 2 >= columns);
        expect(crops).toEqual([{x: 0, y: 0, width: Math.min(width, 60 * rounded), height}]);
        expect(crops[0].width).toBeLessThanOrEqual(width);
        expect(crops[0].width === width).toBe(columns === narrow);
      }
    }),
    {seed: 34_623, numRuns: fastCheckRunCount()}
  );
});

for (const renderer of ['webgl', 'dom', 'canvas'] as const) {
  test(`classify inactive ${renderer} independently of the active pane`, async () => {
    const trial = atlasWindow({renderer});
    expect(await inactiveRenderer(trial.inactiveRendererPorts)).toBe(renderer);
  });
}

test('turnover releases the slot before expecting reacquisition for a second fallback', async () => {
  const trial = atlasWindow();
  const result = await turnover(trial, trial.turnoverPorts);
  expect(trial.events).toEqual([
    'before',
    'Control+Shift+E',
    'reacquired',
    'yielded',
    'capture',
    glyphPage(1),
    glyphPage(0),
    'Control+Shift+W',
    'Control+Shift+E',
    'reacquired',
    'yielded',
    'capture',
    'Control+Shift+W',
    'restored'
  ]);
  expect(trial.reports.get('turnover')).toEqual(result);
});

for (const [fault, restored, message] of [
  ['pixels', {image: 'corrupt'}, 'Returning page differs'],
  ['renderer', {renderer: 'dom'}, 'Renderer changed'],
  ['contexts', {contexts: 0}, 'Wrong context count']
] as const) {
  test(`turnover saves before rejecting invalid restored ${fault}`, async () => {
    const trial = atlasWindow({restored});
    await expect(turnover(trial, trial.turnoverPorts)).rejects.toThrow(message);
    expect(trial.reports.has('before-repaint')).toBe(true);
    expect(trial.reports.get('turnover')).toMatchObject({restored: trial.reports.get('before-repaint')});
  });
}

test('compareReference transfers the initial dimensions to the control and verifies both captures', async () => {
  const trial = atlasWindow();
  const observed = await turnover(trial, trial.turnoverPorts);
  const control = atlasWindow({control: true, renderer: 'canvas'});
  await compareReference(control.probe, control.evidence, observed, {
    trialEvidence: trial.evidence,
    ports: control.referencePorts
  });
  expect(control.events).toEqual(['Control+Shift+E', {cols: 104, rows: 22}, glyphCycle().start, 'capture']);
  expect(trial.reports.get('comparison')).toMatchObject({
    reference: {state: control.reports.get('reference'), artifact: 'matching'}
  });
});

for (const name of ['initial', 'returned'] as const) {
  for (const [fault, patch, message] of [
    ['glyph hash', {glyphHash: 'corrupt'}, 'Returning page differs'],
    ['geometry', {rows: 23}, 'Fallback geometry changed']
  ] as const) {
    test(`compareReference rejects changed ${name} ${fault}`, async () => {
      const trial = atlasWindow();
      const observed = await turnover(trial, trial.turnoverPorts);
      if (!observed.fallback) throw new Error('Missing fallback observation');
      const fallback = {...observed.fallback, [name]: {...observed.fallback[name], ...patch}};
      const control = atlasWindow({control: true, renderer: 'canvas'});
      await expect(
        compareReference(
          control.probe,
          control.evidence,
          {...observed, fallback},
          {trialEvidence: trial.evidence, ports: control.referencePorts}
        )
      ).rejects.toThrow(message);
      expect(control.events[1]).toEqual({cols: 104, rows: fallback.initial.rows});
    });
  }
}

test('different crop bytes survive identical full-frame inputs and fail comparison', async () => {
  const digestControl = process.env.ATLAS_CONTROL;
  const digestCrop = digestControl ? atlasControlDigest(digestControl) : undefined;
  const trial = atlasWindow({crops: ['first', 'second'], digestCrop: digestCrop ?? ((crop) => digest(crop))});
  const observed = await turnover(trial, trial.turnoverPorts);
  if (!observed.fallback) throw new Error('Expected two fallback captures');
  const {initial, returned} = observed.fallback;
  expect(initial.hash).toEqual(returned.hash);
  expect(initial.glyphHash).toBe(digest(Buffer.from('first')));
  expect(returned.glyphHash).toBe(digest(Buffer.from('second')));
  const control = atlasWindow({control: true, renderer: 'canvas', crops: ['first']});
  await expect(
    compareReference(control.probe, control.evidence, observed, {
      trialEvidence: trial.evidence,
      ports: control.referencePorts
    })
  ).rejects.toThrow('Returning page differs');
  expect(trial.reports.get('turnover')).toEqual(observed);
});
