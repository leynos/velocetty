/** @file Classify compositor and renderer evidence without process or DOM access. */
import type {Ownership} from './x11-ownership';

/** Example: conflicting positive compositor evidence is unconfirmed. */
export function backendFor(ownership: Ownership['kind'], attached: boolean) {
  if (ownership === 'unavailable' || (ownership === 'owned') === attached) return 'unconfirmed';
  return attached ? 'wayland' : 'x11';
}

/** Example: two observed buffers do not uniquely identify a single pane's renderer. */
export function rendererFor(buffers: number, textLayer: boolean, completeRows = false) {
  if (buffers === 1) return 'webgl';
  if (buffers !== 0) return 'unconfirmed';
  if (textLayer) return 'canvas';
  return completeRows ? 'dom' : 'unconfirmed';
}
