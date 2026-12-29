/**
 * @file Install Canvas for the pinned xterm 5.3 reference build.
 *
 * The fixture keeps xterm 5.3.0 and Canvas 0.5.0 as its pre-v6 comparison
 * baseline. Scoped xterm 6 builds do not load that retired add-on: `scoped.ts`
 * aliases this module to `dom-fallback.ts` instead.
 */
import type {Terminal} from 'xterm';
import {CanvasAddon} from 'xterm-addon-canvas';

/** Example: selectFallback(term) installs Canvas and returns the renderer label. */
export function selectFallback(term: Pick<Terminal, 'loadAddon'>) {
  term.loadAddon(new CanvasAddon());
  return 'Canvas';
}
