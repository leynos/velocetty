/** @file Read and record Electron window bounds independently of user settings. */
import type {BrowserWindow} from 'electron';

import Config from 'electron-store';
import {z} from 'zod';
import {createPrivateStore} from './private-store';

export const defaults = {
  windowPosition: [50, 50] satisfies [number, number],
  windowSize: [540, 380] satisfies [number, number]
};

const cfg = createPrivateStore((options) => new Config(options));
const positionSchema = z.tuple([z.int32(), z.int32()]);
const sizeSchema = z.tuple([z.int32().positive(), z.int32().positive()]);

/** Example: get().size returns [540, 380] when the saved dimensions are invalid. */
export function get() {
  const position = positionSchema.safeParse(cfg.get('windowPosition')).data ?? defaults.windowPosition;
  const size = sizeSchema.safeParse(cfg.get('windowSize')).data ?? defaults.windowSize;
  return {position, size};
}

/** Example: recordState(win) remembers the bounds of a closing window. */
export function recordState(win: BrowserWindow) {
  cfg.set('windowPosition', win.getPosition());
  cfg.set('windowSize', win.getSize());
}
