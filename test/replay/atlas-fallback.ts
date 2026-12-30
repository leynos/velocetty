/** @file Select an independent fallback reference for the observed terminal revision. */
import type {Renderer, Revision} from './filmstrip';

/** Example: a measured 5.5 DOM fallback selects a DOM reference even though Canvas remains supported. */
export function fallbackReferenceRenderer(revision: Revision, actual: Renderer): Renderer {
  const required = {'5.3': 'canvas', '5.5': undefined, '6.0': 'dom'}[revision];
  if (required && actual !== required) {
    throw new Error(`xterm.js ${revision} fallback must be ${required}, observed ${actual}`);
  }
  if (revision === '5.5' && actual === 'webgl') {
    throw new Error('xterm.js 5.5 fallback must be Canvas or DOM, observed WebGL');
  }
  return actual;
}
