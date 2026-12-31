/**
 * @file Check startup and sixel rendering against the real renderer CSP.
 * A separate console-probe.mjs launch requires a blocked inline script to
 * reach the same spawn tracker that checks the clean start-up path.
 * Usage: RUN_E2E=1 bun test test/e2e/renderer-csp.e2e.test.ts after an app build.
 */
import path from 'node:path';
import {spawn} from 'node:child_process';
import electron from 'electron';
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';

import {observeSixelOutput, seedSixelShell, verifySixelOutput} from './sixel-probe';
import {spawnConsoleProbe} from './spawn-console-probe';
import {detectSpawnCspViolations} from './csp-violation-detection';
import {cleanupSpawnedProcess, waitForSpawnLaunch, waitForStability} from './spawn-lifecycle';
import {createSpawnOutputTracker, setupSpawnOutputHandlers} from './spawn-output';
import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  startRendererConsoleMonitor,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';

const e2eTest = process.env.RUN_E2E === '1' ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 60_000 : 45_000;

const launchTarget = () => {
  const packaged = resolveLaunchConfig();
  if (process.env.E2E_CSP_DEV_TARGET !== '1') return packaged;
  return {
    pathToBinary: String(electron),
    launchArgs: [...packaged.launchArgs, 'dist/app/e2e-entry.mjs']
  };
};

e2eTest(
  'spawn forwards exactly one CSP violation for an inline script in the test window',
  async () => {
    const {code, signal, tracker} = await spawnConsoleProbe('csp');
    expect({code, signal}, tracker.getOutput().slice(-2000)).toEqual({code: 0, signal: null});
    expect(tracker.getDiagnosticOutput()).toContain('[e2e] renderer-ready');
    const violations = detectSpawnCspViolations(tracker);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/inline script.*script-src/i);
  },
  40_000
);

// Collect from process creation even in the Playwright lane. Attaching a page
// listener after firstWindow() can miss policy errors in the initial HTML.
e2eTest(
  'startup has no renderer CSP violations',
  async () => {
    const {pathToBinary, launchArgs} = launchTarget();
    const isolated = await createIsolatedE2EEnvironment();
    const tracker = createSpawnOutputTracker();
    let child: ReturnType<typeof spawn> | null = null;
    try {
      child = spawn(pathToBinary, launchArgs, {
        env: {...isolated.env, RUN_E2E: '1'},
        stdio: ['ignore', 'pipe', 'pipe']
      });
      setupSpawnOutputHandlers(child, tracker, process.env.E2E_DEBUG === '1');
      await waitForSpawnLaunch(child, timeoutMs);
      await tracker.waitForSpawnOutput(/\[e2e\] renderer-ready/, timeoutMs - 5000);
      await waitForStability(2000);
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      expect(detectSpawnCspViolations(tracker)).toEqual([]);
      expect(tracker.extractCriticalRendererErrors()).toEqual([]);
    } finally {
      await cleanupSpawnedProcess(child).finally(isolated.cleanup);
    }
  },
  timeoutMs
);

e2eTest(
  'renders a sixel image without a CSP error',
  async () => {
    const {pathToBinary, launchArgs} = launchTarget();
    const isolated = await createIsolatedE2EEnvironment();
    try {
      await seedSixelShell(isolated);
      const app = await _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs],
        env: {...isolated.env, RUN_E2E: '1', ELECTRONMON_LOGLEVEL: 'error'},
        timeout: timeoutMs
      });

      try {
        const page = await withTimeout(app.firstWindow(), timeoutMs);
        const monitor = startRendererConsoleMonitor(page);
        try {
          await waitForRendererReady(page, timeoutMs);
          // observeSixelOutput reads the painted frame without modifying renderer internals.
          await verifySixelOutput(page, () => observeSixelOutput(app, page));
          expect(monitor.criticalErrors).toEqual([]);
        } finally {
          monitor.stop();
        }
      } finally {
        await app.close();
      }
    } finally {
      await isolated.cleanup();
    }
  },
  timeoutMs
);

const deliveryPlugin = `
let calls = 0;
let windowOpened = false;
exports.onApp = () => {
  const {Notification} = require('electron');
  // Plug-in refresh calls onApp again after the first delivery.
  globalThis.cssWarnings ??= [];
  Notification.prototype.show = function () {
    if (this.title.startsWith('Plugin warning:')) globalThis.cssWarnings.push(this.title + ' ' + this.body);
  };
};
exports.onWindow = () => { windowOpened = true; };
exports.decorateConfig = config => {
  // The first call after onWindow is inspection. Only delivery adds the hook.
  if (!windowOpened || ++calls === 1) return config;
  return {...config, css: config.css + '.tab_tab {color:red}'};
};
`;

e2eTest(
  'renderer delivery reports the local plug-in once when inspection was clean',
  async () => {
    const profile = await createIsolatedE2EEnvironment();
    try {
      const configDir = profile.velocettyConfigDir;
      const name = 'delivery-theme';
      await profile.seedFile({
        configDir,
        fileName: 'config.json5',
        contents: JSON.stringify({config: {}, plugins: [], localPlugins: [name]})
      });
      await profile.seedFile({
        configDir: path.join(configDir, 'plugins', 'local', name),
        fileName: 'index.js',
        contents: deliveryPlugin
      });
      const app = await _electron.launch({
        executablePath: String(electron),
        args: ['--no-sandbox', path.resolve('dist/app/e2e-entry.mjs')],
        env: {...profile.env, RUN_E2E: '1'}
      });
      try {
        const page = await app.firstWindow({timeout: timeoutMs});
        await waitForRendererReady(page, timeoutMs);
        const warnings = await app.evaluate(() => globalThis.cssWarnings);
        expect(warnings).toEqual([
          expect.stringContaining('Plugin warning: delivery-theme Retired CSS selectors: .tab_tab.')
        ]);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  },
  100_000
);
