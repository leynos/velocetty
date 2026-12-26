/**
 * @file Checks that the renderer CSP permits the default-on sixel image path.
 * Usage: RUN_E2E=1 bun test test/e2e/renderer-csp.e2e.test.ts after an app build.
 */
import path from 'node:path';
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';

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
  if (process.env.E2E_CSP_DEV_TARGET !== '1') {
    return {...resolveLaunchConfig(), cwd: process.cwd()};
  }

  return {
    pathToBinary: path.resolve('node_modules/electron/dist/electron'),
    launchArgs: ['--no-sandbox', '--disable-setuid-sandbox', 'dist/app/e2e-entry.mjs'],
    cwd: process.cwd()
  };
};

/** Exercises the image addon inside Playwright's serialized page callback. */
const measureSixelImageUsage = async () => {
  type ImageAddon = {readonly storageUsage: number};
  type Terminal = {
    readonly _addonManager?: {readonly _addons?: ReadonlyArray<{readonly instance: unknown}>};
    write(data: string, callback: () => void): void;
  };
  type Fiber = {readonly stateNode?: {readonly term?: Terminal}; readonly return?: Fiber};

  const readInitialFiber = (): Fiber => {
    const wrapper = document.querySelector('.term_wrapper');
    if (!wrapper) throw new Error('The active terminal wrapper is missing.');
    const key = Object.getOwnPropertyNames(wrapper).find((name) => name.startsWith('__reactFiber$'));
    if (!key) throw new Error('The terminal React fibre is missing.');

    // SAFETY: React stores its fibre on this property; every field is
    // checked before use and traversal stops at the first missing link.
    return Object.getOwnPropertyDescriptor(wrapper, key)?.value as Fiber;
  };

  const findTerminal = (): Terminal => {
    let fiber: Fiber | undefined = readInitialFiber();
    for (let depth = 0; depth < 80 && fiber; depth += 1) {
      const term = fiber.stateNode?.term;
      if (term?.write) return term;
      fiber = fiber.return;
    }
    throw new Error('The active xterm instance is missing.');
  };

  const findImageAddon = (term: Terminal): ImageAddon => {
    const addon = term._addonManager?._addons
      ?.map(({instance}) => instance)
      .find(
        (instance): instance is ImageAddon =>
          typeof instance === 'object' && instance !== null && 'storageUsage' in instance
      );
    if (!addon) throw new Error('The image addon is not active.');
    return addon;
  };

  const term = findTerminal();
  const addon = findImageAddon(term);
  const before = addon.storageUsage;
  // The sequence defines a small red sixel tile and exercises the addon's
  // WebAssembly decode path under the renderer policy.
  await new Promise<void>((resolve) => term.write('\x1BPq#0;2;100;0;0#0!10~\x1B\\', resolve));
  return {before, after: addon.storageUsage};
};

e2eTest(
  'renders a sixel image without a CSP error',
  async () => {
    const isolated = await createIsolatedE2EEnvironment();
    const {pathToBinary, launchArgs, cwd} = launchTarget();
    const app = await withTimeout(
      _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs],
        cwd,
        env: {...isolated.env, RUN_E2E: '1', ELECTRONMON_LOGLEVEL: 'error'},
        timeout: timeoutMs
      }),
      timeoutMs
    );

    try {
      const page = await withTimeout(app.firstWindow(), timeoutMs);
      const monitor = startRendererConsoleMonitor(page);
      try {
        await waitForRendererReady(page, timeoutMs);
        const imageUsage = await page.evaluate(measureSixelImageUsage);

        expect(imageUsage.after).toBeGreaterThan(imageUsage.before);
        expect(monitor.criticalErrors).toEqual([]);
      } finally {
        monitor.stop();
      }
    } finally {
      await app.close();
      await isolated.cleanup();
    }
  },
  timeoutMs
);
