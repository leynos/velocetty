/** @file Run the bounded pinned corpus through Electron's Linux fast lane. */
import path from 'node:path';
import {test} from 'bun:test';
import {_electron} from 'playwright';
import {runReplay} from '../replay/run';

const replayTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;

replayTest(
  'pinned synthetic PTY trace reaches the terminal and presented frame',
  async () => {
    await runReplay({
      destination: path.resolve('dist/tmp/root/test/baud-replay'),
      executablePath: path.resolve('node_modules/electron/dist/electron'),
      entry: 'dist/app/e2e-entry.mjs',
      locale: 'C.UTF-8',
      now: () => performance.now(),
      launchApp: (options) => _electron.launch(options)
    });
  },
  120_000
);
