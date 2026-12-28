/** @file Confirm that a real renderer error reaches the spawn driver's critical-error filter. */
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {expect, test} from 'bun:test';
import electron from 'electron';

import {createIsolatedE2EEnvironment} from './electron-e2e-helpers';
import {sandboxArgs} from './spawn-lifecycle';
import {createSpawnOutputTracker, setupSpawnOutputHandlers} from './spawn-output';

const e2eTest = process.env.RUN_E2E === '1' ? test : test.skip;

e2eTest(
  'spawn detects an error from the real Electron console',
  async () => {
    const home = await createIsolatedE2EEnvironment();
    const args = sandboxArgs(process.platform, process.env);
    try {
      const child = spawn(String(electron), [...args, 'test/e2e/console-probe.mjs'], {
        env: {...home.env, RUN_E2E: '1'},
        timeout: 30_000,
        killSignal: 'SIGKILL'
      });
      const tracker = createSpawnOutputTracker();
      setupSpawnOutputHandlers(child, tracker, process.env.E2E_DEBUG === '1');
      const [code, signal] = await once(child, 'close');
      const output = tracker.getDiagnosticOutput();
      expect({code, signal}, tracker.getOutput().slice(-2000)).toEqual({code: 0, signal: null});
      expect(output).toContain('[e2e] renderer-ready');
      expect(tracker.extractCriticalRendererErrors()).toEqual(['probe failure']);
      // A development extension may wrap console.error and supply its own source URL.
      expect(output).toMatch(/\[e2e\]\[renderer-error\] \S+:\d+ probe failure/);
    } finally {
      await home.cleanup();
    }
  },
  40_000
);
