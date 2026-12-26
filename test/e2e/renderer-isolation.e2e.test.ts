/** @file Check the real terminal document and its sandboxed preload. */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
const launchTest = process.env.RUN_E2E === '1' ? test : test.skip;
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
launchTest(
  'start a terminal with only the restricted renderer bridge',
  async () => {
    const profile = await createIsolatedE2EEnvironment();
    try {
      const binary = await Bun.file('node_modules/electron/path.txt').text();
      const app = await _electron.launch({
        executablePath: path.resolve('node_modules/electron/dist', binary.trim()),
        args: [...resolveLaunchConfig().launchArgs, path.resolve('dist/app')],
        env: {...profile.env, RUN_E2E: '1'}
      });
      try {
        const page = await app.firstWindow({timeout: 60_000});
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.name));
        await waitForRendererReady(page, 45_000);
        expect(
          await page.evaluate(() => ['require', 'process', 'ipcRenderer'].filter((key) => key in globalThis))
        ).toEqual([]);
        expect(await page.evaluate(() => Object.keys(globalThis.velocetty ?? {}))).toContain('onReady');
        await page.locator('.xterm').first().waitFor({state: 'visible'});
        const {before, after} = await page.evaluate(measureSixelImageUsage);
        expect(after).toBeGreaterThan(before);
        expect(errors).toEqual([]);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  },
  125_000
);
