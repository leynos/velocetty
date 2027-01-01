/**
 * @file Exercise packaged.ts against the Linux release binary in the deep lane.
 * Its stty checks compare the live PTY with the grid on each side of a resize.
 */
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';

test('the packaged PTY follows the terminal grid and closes on shell exit', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires the unpacked Linux build and X11');
  test.setTimeout(150_000);
  const {stdout} = await promisify(execFile)(
    'python3',
    [
      'test/replay/bounded_xvfb.py',
      '135',
      'bun',
      'test/runtime-smoke/packaged.ts',
      path.resolve('dist/linux-unpacked/hyper')
    ],
    {env: {...process.env, WAYLAND_DISPLAY: ''}}
  );
  expect(stdout).toContain('Shell exited');
});
