/** @file Install the pinned xterm 5.3 fallback when WebGL is unavailable. */
import type {Terminal} from 'xterm';
import {CanvasAddon} from 'xterm-addon-canvas';

/** Example: selectFallback(term) installs Canvas and returns the renderer label. */
export function selectFallback(term: Terminal) {
  term.loadAddon(new CanvasAddon());
  return 'Canvas';
}
