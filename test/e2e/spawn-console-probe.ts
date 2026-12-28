/**
 * @file Run console-probe.mjs in a fresh Electron profile and collect both streams through close.
 * The console and CSP controls share the production error marker and spawn tracker.
 */
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {expect} from 'bun:test';
import electron from 'electron';

import {createIsolatedE2EEnvironment} from './electron-e2e-helpers';
import {createSpawnOutputTracker, setupSpawnOutputHandlers} from './spawn-output';

/** Example: await spawnConsoleProbe('csp') to inspect a real Chromium policy diagnostic. */
export async function spawnConsoleProbe(mode: 'console' | 'csp') {
  const home = await createIsolatedE2EEnvironment();
  const disableSandbox =
    process.platform === 'linux' && (process.env.CI === 'true' || process.env.ELECTRON_DISABLE_SANDBOX === '1');
  const args = disableSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : [];
  try {
    const child = spawn(String(electron), [...args, 'test/e2e/console-probe.mjs', mode], {
      env: {...home.env, RUN_E2E: '1'},
      timeout: 30_000,
      killSignal: 'SIGKILL'
    });
    const tracker = createSpawnOutputTracker();
    setupSpawnOutputHandlers(child, tracker);
    const [code, signal] = await once(child, 'close');
    const output = tracker.getOutput();
    expect({code, signal}, output.slice(-2000)).toEqual({code: 0, signal: null});
    expect(output).toContain('[e2e] renderer-ready');
    return tracker;
  } finally {
    await home.cleanup();
  }
}
