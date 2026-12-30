/**
 * @file Exercise packaged.ts against the Linux release binary in the deep lane.
 * Its stty checks compare the live PTY with the grid on each side of a resize.
 */
import {execFile} from 'node:child_process';
import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'playwright/test';

import {lastStage} from '../runtime-smoke/packaged-progress';

test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires the unpacked Linux build and X11');
test.describe.configure({timeout: 150_000});

const runPackaged = async (executablePath: string, searchPath = process.env.PATH) => {
  const {stdout} = await promisify(execFile)(
    'python3',
    ['test/replay/bounded_xvfb.py', '135', 'bun', 'test/runtime-smoke/packaged.ts', executablePath],
    {env: {...process.env, PATH: searchPath, WAYLAND_DISPLAY: ''}}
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

// Bash has opened the redirect when the wrapper runs. Record each phase
// independently so a missing wrapper cannot make the controls pass.
const stty = `#!/bin/bash
set -eu
if [[ "$*" == size ]]; then
  case "$(readlink /proc/$$/fd/1)" in
    "$HOME"/initial-*) touch "$0.initial" ;;
    "$HOME"/resized-*)
      touch "$0.resized"
      if [[ -f "$0.mismatch" ]]; then
        echo '0 0'
        exit 0
      fi
      ;;
  esac
  sleep 0.25
fi
exec /usr/bin/stty "$@"
`;

async function runControl(mode: 'delayed' | 'mismatch') {
  const folder = await mkdtemp(path.join(tmpdir(), 'pty-control-'));
  try {
    await writeFile(path.join(folder, 'stty'), stty, {mode: 0o700});
    if (mode === 'mismatch') await writeFile(path.join(folder, 'stty.mismatch'), '');
    const result = runPackaged(path.resolve('dist/linux-unpacked/hyper'), `${folder}:${process.env.PATH}`);
    if (mode === 'mismatch') await expect(result).rejects.toThrow(/^Packaged PTY failed during resized stty$/);
    else {
      const stdout = await result;
      expect(stdout.split('\n').includes('Shell exited')).toBe(true);
    }
    const markers = await readdir(folder);
    expect(markers.includes('stty.initial') && markers.includes('stty.resized')).toBe(true);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
}

test('the packaged PTY handles delayed writes to both empty redirects', async () => {
  await runControl('delayed');
});

test('a deliberate resized PTY mismatch reports only its measurement stage', async () => {
  await runControl('mismatch');
});
