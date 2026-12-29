/**
 * @file Run the real atlas crop and subscription callbacks with browser-side fakes.
 * Counts are observed through the same handle that the live trial disposes.
 */
import {expect, test} from 'bun:test';
import type {Rectangle} from 'electron';
import type {Page, ElectronApplication} from 'playwright';
import {z} from 'zod';
import {observeAtlasEvents, stopObserving} from '../replay/atlas-observer';
import {cropGlyphs} from '../replay/atlas-queries';

function cropApp(width: number, height: number) {
  const crops: Rectangle[] = [];
  const nativeImage = {
    createFromBuffer: (bytes: Buffer) => {
      expect(bytes).toEqual(Buffer.from('screen'));
      return {
        getSize: () => ({width, height}),
        crop: (rect: Rectangle) => {
          crops.push(rect);
          return {toPNG: () => Buffer.from('glyphs')};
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
    expect(await cropGlyphs(app, Buffer.from('screen'), columns)).toEqual(Buffer.from('glyphs'));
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
      evaluateHandle: async <T>(read: () => T) => {
        const state = read();
        return {
          evaluate: async <U>(action: (value: T) => U) => action(state),
          dispose: async () => {
            disposed++;
          }
        };
      }
    });
  return {page, disposals: () => disposed};
}

test('observe distinct atlas counters and dispose all three subscriptions and the handle', async () => {
  const changed = eventSource();
  const added = eventSource();
  const removed = eventSource();
  const addon = {
    onChangeTextureAtlas: changed.subscribe,
    onAddTextureAtlasCanvas: added.subscribe,
    onRemoveTextureAtlasCanvas: removed.subscribe
  };
  const term = {_addonManager: {_addons: [{instance: {}}, {instance: addon}]}};
  const original = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  Object.defineProperty(globalThis, '__baudProbe', {configurable: true, value: {term}});
  try {
    const browser = observerPage();
    const handle = await observeAtlasEvents(browser.page);
    const events = await handle.evaluate((state) => state.events);
    expect(events).toEqual({changed: 0, added: 0, removed: 0, tracksRemoval: true, observable: true});
    changed.fire();
    added.fire();
    added.fire();
    for (let i = 0; i < 3; i++) removed.fire();
    expect(events).toEqual({changed: 1, added: 2, removed: 3, tracksRemoval: true, observable: true});
    await stopObserving(handle);
    for (const source of [changed, added, removed]) {
      expect(source.disposals()).toBe(1);
      source.fire();
    }
    expect(events).toMatchObject({changed: 1, added: 2, removed: 3});
    expect(browser.disposals()).toBe(1);
  } finally {
    if (original) Object.defineProperty(globalThis, '__baudProbe', original);
    else Reflect.deleteProperty(globalThis, '__baudProbe');
  }
});
