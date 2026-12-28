/**
 * @file Run console-probe.mjs in a fresh Electron profile and collect both streams through close.
 * The console and CSP controls share the production error marker and spawn tracker.
 */
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {sandboxArgs} from './spawn-lifecycle';
import electron from 'electron';

import {createIsolatedE2EEnvironment} from './electron-e2e-helpers';
import {createSpawnOutputTracker, setupSpawnOutputHandlers} from './spawn-output';

/** Example: await spawnConsoleProbe('csp') to inspect a real Chromium policy diagnostic. */
export async function spawnConsoleProbe(mode: 'console' | 'csp') {
  const home = await createIsolatedE2EEnvironment();
  const args = sandboxArgs(process.platform, process.env);
  try {
    const child = spawn(String(electron), [...args, 'test/e2e/console-probe.mjs', mode], {
      env: {...home.env, RUN_E2E: '1'},
      timeout: 30_000,
      killSignal: 'SIGKILL'
    });
    const tracker = createSpawnOutputTracker();
    setupSpawnOutputHandlers(child, tracker, process.env.E2E_DEBUG === '1');
    const [code, signal] = await once(child, 'close');
    return {code, signal, tracker};
  } finally {
    await home.cleanup();
  }
}
