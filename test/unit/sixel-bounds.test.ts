/** @file Check Sixel guard boundaries, failure handling, and bounded diagnostics. */
import {createGuardState} from '../../lib/utils/sixel-handler-adapter';
import {expect, mock, test} from 'bun:test';

import {loadImages, protectImages, readSixelMetrics} from '../../lib/utils/sixel-bounds';
import {DEFAULT_SIXEL_LIMITS} from '../../lib/utils/sixel-raster-policy';
import type {SixelDiagnostic} from '../../lib/utils/sixel-handler-adapter';

function fixture(width: number, height: number, report: (diagnostic: SixelDiagnostic) => void = () => {}) {
  const actions: string[] = [];
  const handler = {
    _dec: {width, height, release: () => actions.push('release')},
    unhook: (success: boolean) => {
      actions.push(success ? 'publish' : 'cancel');
      return true;
    }
  };
  const addon = {_handlers: new Map([['sixel', handler]]), dispose: () => actions.push('dispose')};
  const result = protectImages(addon, {state: createGuardState(), report});
  return {actions, addon, handler, result};
}

test('invalid axes release the decoder without publishing or running cursor work', () => {
  for (const [width, height] of [
    [0, Number.MAX_SAFE_INTEGER],
    [1, 4097],
    [4097, 1],
    [1, 0],
    [1, Infinity],
    [Number.NaN, 1],
    [1.5, 1]
  ] as const) {
    const {actions, handler, result} = fixture(width, height);
    expect(result).toEqual({status: 'guarded'});
    expect(handler.unhook(true)).toBe(true);
    expect(actions).toEqual(['release']);
  }
});

test('the accepted boundary preserves publish and cancel behaviour', () => {
  for (const size of [1, 12, DEFAULT_SIXEL_LIMITS.axis]) {
    const {actions, handler} = fixture(size, size);
    handler.unhook(true);
    handler.unhook(false);
    expect(actions).toEqual(['publish', 'cancel']);
  }
});

test('incompatible registry results are explicit and dispose at the load boundary', () => {
  const diagnostics: SixelDiagnostic[] = [];
  let disposed = false;
  const addon = {
    dispose() {
      disposed = true;
    }
  };

  expect(
    protectImages(addon, {state: createGuardState(), report: (diagnostic) => diagnostics.push(diagnostic)})
  ).toEqual({
    status: 'unsupported',
    reason: 'registry-contract-mismatch'
  });
  expect(disposed).toBe(false);

  class IncompatibleImages {
    dispose() {
      disposed = true;
    }
  }
  const result = loadImages({loadAddon: () => {}}, true, IncompatibleImages, {
    report: (diagnostic) => diagnostics.push(diagnostic)
  });

  expect(result).toEqual({status: 'unsupported', reason: 'registry-contract-mismatch'});
  expect(disposed).toBe(true);
  expect(diagnostics).toEqual([{category: 'registry-contract-mismatch'}, {category: 'registry-contract-mismatch'}]);
});

test('a registered Sixel handler without a callable finalizer is rejected', () => {
  const diagnostics: SixelDiagnostic[] = [];
  const addon = {_handlers: new Map([['sixel', {unhook: undefined}]]), dispose: () => {}};
  const result = protectImages(addon, {
    state: createGuardState(),
    report: (diagnostic) => diagnostics.push(diagnostic)
  });

  expect(result).toEqual({status: 'unsupported', reason: 'registry-contract-mismatch'});
  expect(diagnostics).toEqual([{category: 'registry-contract-mismatch'}]);
});

test('aborted decodes retain the add-on release path without duplicate release', () => {
  const {actions, handler} = fixture(0, 0);
  Object.assign(handler, {_aborted: true});
  handler.unhook(true);
  expect(actions).toEqual([]);
});

test('invalid dimensions produce one bounded diagnostic per handler', () => {
  const diagnostics: SixelDiagnostic[] = [];
  const {handler} = fixture(0, 33, (diagnostic) => diagnostics.push(diagnostic));
  handler.unhook(true);
  handler.unhook(true);

  expect(diagnostics).toEqual([
    {
      category: 'empty-or-oversized-raster',
      axisLimit: DEFAULT_SIXEL_LIMITS.axis,
      width: 0,
      height: 33,
      widthRejected: true,
      heightRejected: false,
      pixelBudgetRejected: false
    }
  ]);
});

test('normal dimensions do not emit diagnostics', () => {
  const diagnostics: SixelDiagnostic[] = [];
  const {handler} = fixture(32, 30, (diagnostic) => diagnostics.push(diagnostic));
  handler.unhook(true);
  expect(diagnostics).toEqual([]);
});

test('image loading respects imageSupport and uses the configured pixel budget', () => {
  const actions: string[] = [];
  const handler = {
    _dec: {width: 0, height: 33, release: () => actions.push('release')},
    unhook: (_success: boolean) => {
      actions.push('publish');
      return true;
    }
  };
  class Images {
    readonly _handlers = new Map<string, typeof handler>();
    constructor({pixelLimit}: {pixelLimit: number}) {
      expect(pixelLimit).toBe(DEFAULT_SIXEL_LIMITS.pixels);
      actions.push('create');
    }
    dispose() {
      actions.push('dispose');
    }
  }
  const terminal = {loadAddon: (addon: Images) => addon._handlers.set('sixel', handler)};

  expect(loadImages(terminal, false, Images)).toEqual({status: 'disabled'});
  expect(actions).toEqual([]);
  expect(loadImages(terminal, true, Images, {report: () => {}})).toEqual({status: 'loaded'});
  handler.unhook(true);
  expect(actions).toEqual(['create', 'release']);
});

test('a shared terminal state prevents a duplicate guard and reports a pixel-only rejection once', () => {
  const diagnostics: SixelDiagnostic[] = [];
  const state = createGuardState();
  const options = {state, limits: {axis: 8, pixels: 12}, report: (event: SixelDiagnostic) => diagnostics.push(event)};
  const releases: string[] = [];
  const handler = {
    _dec: {width: 4, height: 4, release: () => releases.push('released')},
    unhook: (_ok: boolean) => false
  };
  const addon = {_handlers: new Map([['sixel', handler]]), dispose: () => {}};
  expect(protectImages(addon, options)).toEqual({status: 'guarded'});
  const guarded = handler.unhook;
  expect(protectImages(addon, options)).toEqual({status: 'already-guarded'});
  expect(handler.unhook).toBe(guarded);
  handler.unhook(true);
  handler.unhook(true);
  expect(releases).toEqual(['released', 'released']);
  expect(state.metrics.snapshot()).toMatchObject({rejected: 2, suppressedWarnings: 1, pixelBudgetRejected: 2});
  expect(diagnostics).toEqual([
    {
      category: 'empty-or-oversized-raster',
      axisLimit: 8,
      width: 4,
      height: 4,
      widthRejected: false,
      heightRejected: false,
      pixelBudgetRejected: true
    }
  ]);
});

test('malformed dimensions have bounded diagnostics and independent terminal counters', () => {
  const state = createGuardState();
  const diagnostics: SixelDiagnostic[] = [];
  const options = {state, report: (event: SixelDiagnostic) => diagnostics.push(event)};
  const handler = {
    _dec: {width: Number.NaN, height: 100_000, release: () => {}},
    unhook: (_success: boolean) => false
  };
  const unsupported = {dispose: () => {}};
  const addon = {...unsupported, _handlers: new Map([['sixel', handler]])};
  protectImages(addon, options);
  handler.unhook(true);
  protectImages(unsupported, options);
  protectImages(unsupported, options);
  expect(diagnostics).toHaveLength(2);
  expect(diagnostics[0]).toMatchObject({width: null, height: 65_535});
  expect(state.metrics.snapshot()).toEqual({
    rejected: 1,
    widthRejected: 1,
    heightRejected: 1,
    pixelBudgetRejected: 0,
    suppressedWarnings: 0,
    disabledHandlers: 1
  });
  expect(createGuardState().metrics.snapshot()).toMatchObject({rejected: 0, disabledHandlers: 0});
});

test('reloading images on one terminal keeps a shared handler wrapped only once', () => {
  const handler = {unhook: () => true};
  class Images {
    readonly _handlers = new Map([['sixel', handler]]);
    dispose() {}
  }
  const terminal = {loadAddon: () => {}};
  expect(loadImages(terminal, true, Images)).toEqual({status: 'loaded'});
  const guarded = handler.unhook;
  expect(loadImages(terminal, true, Images)).toEqual({status: 'loaded'});
  expect(handler.unhook).toBe(guarded);
});

test('default diagnostics isolate terminals and never claim an explicitly supplied guard', () => {
  class IncompatibleImages {
    dispose() {}
  }
  const first = {loadAddon: () => {}};
  const second = {loadAddon: () => {}};
  const state = createGuardState();
  const report = mock(() => {});
  expect(readSixelMetrics(first)).toBeUndefined();
  loadImages(first, true, IncompatibleImages, {state, report});
  expect(state.metrics.snapshot().disabledHandlers).toBe(1);
  expect(readSixelMetrics(first)).toBeUndefined();

  loadImages(first, true, IncompatibleImages, {report});
  expect(readSixelMetrics(first)?.disabledHandlers).toBe(1);
  expect(readSixelMetrics(second)).toBeUndefined();
  loadImages(second, true, IncompatibleImages, {report});
  loadImages(second, true, IncompatibleImages, {report});
  loadImages(first, true, IncompatibleImages, {state, report});
  expect(readSixelMetrics(first)?.disabledHandlers).toBe(1);
  expect(readSixelMetrics(second)?.disabledHandlers).toBe(2);
  expect(state.metrics.snapshot().disabledHandlers).toBe(2);
  expect(report).toHaveBeenCalledTimes(5);
});
