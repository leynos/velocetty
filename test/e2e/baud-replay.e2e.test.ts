/**
 * @file Run the bounded pinned corpus through Electron's Linux fast lane.
 * Give run.ts its own Xvfb so unrelated desktop tests can use their native
 * display size. nodejs.yml retains the report even when the oracle fails.
 */
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {test} from 'bun:test';

const replayTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;

replayTest(
  'pinned synthetic PTY trace reaches the terminal and presented frame',
  async () => {
    const destination = path.resolve('dist/tmp/root/test/baud-replay');
    const command = [process.execPath, 'test/replay/run.ts', destination];
    await promisify(execFile)('xvfb-run', ['-a', '-s', '-screen 0 640x480x24', ...command], {
      env: {...process.env, WAYLAND_DISPLAY: ''},
      timeout: 115_000
    });
  },
  120_000
);
