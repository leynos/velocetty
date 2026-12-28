/** @file Confirm that a real renderer error reaches the spawn driver's critical-error filter. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expect, test} from 'bun:test';
import electron from 'electron';

import {
  createIsolatedE2EEnvironment,
  extractRendererErrorMessage,
  isNonCriticalRendererError
} from './electron-e2e-helpers';

const e2eTest = process.env.RUN_E2E === '1' ? test : test.skip;

e2eTest(
  'spawn detects an error from the real Electron console',
  async () => {
    const home = await createIsolatedE2EEnvironment();
    const disableSandbox =
      process.platform === 'linux' && (process.env.CI === 'true' || process.env.ELECTRON_DISABLE_SANDBOX === '1');
    const args = disableSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : [];
    try {
      const {stdout} = await promisify(execFile)(String(electron), [...args, 'test/e2e/console-probe.mjs'], {
        env: {...home.env, RUN_E2E: '1'},
        timeout: 30_000,
        killSignal: 'SIGKILL'
      });
      expect(stdout).toContain('[e2e] renderer-ready');
      const markers = stdout.split('\n').filter((line) => line.includes('[e2e][renderer-error]'));
      const critical = markers
        .map((line) => extractRendererErrorMessage(line))
        .filter((message) => !isNonCriticalRendererError(message));
      expect(critical).toEqual(['probe failure']);
      // A development extension may wrap console.error and supply its own source URL.
      expect(markers.join('\n')).toMatch(/\[e2e\]\[renderer-error\] \S+:\d+ probe failure/);
    } finally {
      await home.cleanup();
    }
  },
  40_000
);
