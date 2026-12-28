/**
 * @file Decode the renderer's UUID-prefixed PTY frames at a single boundary.
 * Bootstrap and pending file opens must route the same bytes to the same session.
 */
/** Example: splitSessionOutput(uid + 'prompt') separates a 36-character UID from 'prompt'. */
export function splitSessionOutput(frame: string) {
  return {uid: frame.slice(0, 36), content: frame.slice(36)};
}
