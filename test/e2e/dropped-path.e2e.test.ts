/** @file Route an escaped renderer drop to a nested PowerShell PTY in the Linux fast lane. */
import {test} from 'bun:test';
import {execFileSync} from 'node:child_process';

const enabled = process.env.RUN_E2E === '1' && process.platform === 'linux' && Bun.which('pwsh');

test.skipIf(!enabled)(
  'the active renderer session delivers one literal argument through the window data handler',
  () => {
    // The native PTY was compiled for Electron's ABI.
    execFileSync('node_modules/electron/dist/electron', ['test/e2e/dropped-path-pty.mjs'], {
      env: {...process.env, ELECTRON_RUN_AS_NODE: '1'},
      timeout: 35_000
    });
  },
  40_000
);
