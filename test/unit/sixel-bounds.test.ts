/** @file Exercise the image finalization boundary without allocating large images. */
import {expect, test} from 'bun:test';
import {loadImages, protectImages} from '../../lib/utils/sixel-bounds';

function fixture(width: number, height: number) {
  const actions: string[] = [];
  const handler = {
    _dec: {width, height, release: () => actions.push('release')},
    unhook: (success: boolean) => {
      actions.push(success ? 'publish' : 'cancel');
      return true;
    }
  };
  const addon = {_handlers: new Map([['sixel', handler]]), dispose: () => actions.push('dispose')};
  protectImages(addon);
  return {actions, handler};
}

test('invalid axes bypass both canvas and cursor work in one step', () => {
  for (const [width, height] of [
    [0, Number.MAX_SAFE_INTEGER],
    [1, 4097],
    [4097, 1],
    [1, 0],
    [1, Infinity],
    [Number.NaN, 1],
    [1.5, 1]
  ] as const) {
    const {actions, handler} = fixture(width, height);
    expect(handler.unhook(true)).toBe(true);
    expect(actions).toEqual(['release']);
  }
});

test('valid images and cancellations retain normal addon behaviour', () => {
  for (const size of [1, 12, 4096]) {
    const {actions, handler} = fixture(size, size);
    handler.unhook(true);
    handler.unhook(false);
    expect(actions).toEqual(['publish', 'cancel']);
  }
});

test('an incompatible registry disables image handling', () => {
  let disposed = false;
  protectImages({
    dispose: () => {
      disposed = true;
    }
  });
  expect(disposed).toBe(true);
});

test('an aborted decoder has already been released by the addon', () => {
  const {actions, handler} = fixture(0, 0);
  Object.assign(handler, {_aborted: true});
  handler.unhook(true);
  expect(actions).toEqual([]);
});

test('image registration sets the decoder budget and protects the live handler', () => {
  const actions: string[] = [];
  const handler = {
    _dec: {width: 0, height: 5000, release: () => actions.push('release')},
    unhook: (_success: boolean) => {
      actions.push('publish');
      return true;
    }
  };
  class Images {
    readonly _handlers = new Map<string, typeof handler>();
    constructor({pixelLimit}: {pixelLimit: number}) {
      expect(pixelLimit).toBe(16_777_216);
      actions.push('create');
    }
    dispose() {
      actions.push('dispose');
    }
  }
  const terminal = {loadAddon: (addon: Images) => addon._handlers.set('sixel', handler)};
  loadImages(terminal, false, Images);
  expect(actions).toEqual([]);
  loadImages(terminal, true, Images);
  handler.unhook(true);
  expect(actions).toEqual(['create', 'release']);
});
