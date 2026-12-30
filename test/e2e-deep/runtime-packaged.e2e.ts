/**
 * @file Exercise packaged.ts against the Linux release binary in the deep lane.
 * Its stty checks compare the live PTY with the grid on each side of a resize.
 */
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';

import {lastStage} from '../runtime-smoke/packaged-progress';

test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires the unpacked Linux build and X11');
test.describe.configure({timeout: 150_000});

const runPackaged = async (executablePath: string) => {
  const {stdout} = await promisify(execFile)(
    'python3',
    ['test/replay/bounded_xvfb.py', '135', 'bun', 'test/runtime-smoke/packaged.ts', executablePath],
    {env: {...process.env, WAYLAND_DISPLAY: ''}}
  ).catch((error: unknown) => {
    // The raw child-process error includes the command path and stderr.
    throw new Error(`Packaged PTY failed during ${lastStage(error)}`);
  });
  return stdout;
};

test('the packaged PTY follows the terminal grid and closes on shell exit', async () => {
  const stdout = await runPackaged(path.resolve('dist/linux-unpacked/hyper'));
  const expected = [
    'PTY stage: launch',
    'PTY stage: renderer',
    'PTY stage: prompt',
    'PTY stage: initial stty',
    'PTY stage: native resize',
    'PTY stage: resized stty',
    'PTY stage: exit',
    'Shell exited',
    'PTY stage: cleanup'
  ];
  // Restrict assertion diffs to known events so unrelated app output stays private.
  expect(stdout.split('\n').filter((line) => expected.includes(line))).toEqual(expected);
});

test('a missing executable reports only the stage reached by the packaged runner', async () => {
  const missing = path.resolve('dist/linux-unpacked/missing-test-executable');
  await expect(runPackaged(missing)).rejects.toThrow(/^Packaged PTY failed during launch$/);
});
