/** @file Read the owner PID of a Linux X11 window for the display and chrome probes. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

/** Example: lookup(42) asks xprop for window 42's process identifier. */
export const lookup = async (id: number) => {
  const result = await promisify(execFile)('xprop', ['-id', String(id), '_NET_WM_PID'], {timeout: 3000});
  return result.stdout;
};
