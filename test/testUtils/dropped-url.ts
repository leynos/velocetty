/**
 * @file Capture URL drop writes using the real session-input.ts adapter.
 * The Unix PTY double supplies a known foreground executable for literal round trips.
 */
import {droppedInput} from '../../app/utils/dropped-url';
import {insertDroppedPath} from '../../app/ui/session-input';

/** Example: writesFor('https://example.org/', 'sh') returns one single-quoted argument. */
export function writesFor(value: string, foreground: string) {
  const writes: string[] = [];
  const session = {shell: 'bash', pty: {process: foreground, pid: 42}, write: (data: string) => writes.push(data)};
  const input = droppedInput(value, 'darwin');
  if (input.ok)
    insertDroppedPath(session, input.data, {
      platform: 'linux',
      foregroundExecutable: () => foreground,
      report: () => {}
    });
  return writes;
}
