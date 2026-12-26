/** @file Exercise the image finalization boundary without allocating large images. */
import {expect, test} from 'bun:test';
import {protectImages} from '../../lib/utils/sixel-bounds';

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
