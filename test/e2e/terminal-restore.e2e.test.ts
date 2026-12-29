/**
 * @file Packaged Electron regression for hidden terminal output recovery.
 * Usage: Prepare a packaged app, then run with RUN_E2E=1.
 */
import {once} from 'node:events';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import fs from 'fs-extra';
import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';
import {capture} from './terminal-restore-probe';
import {waitForCondition} from '../testUtils/wait-for-condition';

const shouldRun = process.env.RUN_E2E === '1' && process.platform !== 'win32';
const restoreTest = shouldRun ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 45_000 : 30_000;

const counterFixtureCommand =
  `sh -c 'i=0; while [ "$i" -lt 40 ]; do printf "\\r\\033[KCOUNTER-%06d" "$i"; ` +
  `sleep 0.02; i=$((i + 1)); done; printf "\\033]316;stall\\007"; ` +
  `while [ ! -f "$HOME/.velocetty-hidden-start" ]; do sleep 0.02; done; ` +
  `i=40; while [ "$i" -lt 50 ]; do printf "\\r\\033[KCOUNTER-%06d" "$i"; ` +
  `sleep 0.02; i=$((i + 1)); done; printf done > "$HOME/.velocetty-hidden-progress"; ` +
  `printf "\\033]"; head -c 614400 /dev/zero | tr "\\000" x; printf "\\007"; ` +
  `i=50; while [ "$i" -lt 70 ]; do printf "\\r\\033[KCOUNTER-%06d" "$i"; ` +
  `sleep 0.02; i=$((i + 1)); done; printf "\\nRESTORE-%s\\n" END'`;

const launchPackagedApp = async (isolatedEnvironment: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>) => {
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  if (!(await fs.pathExists(pathToBinary))) throw new Error(`Missing packaged app at ${pathToBinary}.`);
  const started = performance.now();
  return _electron
    .launch({
      executablePath: pathToBinary,
      args: [...launchArgs],
      env: {...isolatedEnvironment.env, VELOCETTY_OUTPUT_DEBUG: '1'},
      timeout: process.env.CI === 'true' ? 30_000 : 20_000
    })
    .catch((error: unknown) => {
      const elapsed = Math.round(performance.now() - started);
      throw new Error(`Packaged Electron launch failed on ${process.platform}/${process.arch} after ${elapsed} ms`, {
        cause: error
      });
    });
};

const closePackagedApp = async (app: ElectronApplication) => {
  const child = app.process();
  try {
    await withTimeout(app.close(), 5000);
  } catch (error) {
    // A stalled close must not leave the test process writing into a removed home.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await withTimeout(exited, 5000);
    }
    throw error;
  }
};

const watchOutputTransitions = (page: Page) => {
  let count = 0;
  page.on('console', (message) => {
    if (message.text().startsWith('[terminal-output]')) count += 1;
  });
  return () => count;
};

const startCounterFixture = async (page: Page) => {
  await page.locator('.xterm').last().click();
  await capture.install(page);
  expect(await capture.isActive(page)).toBe(true);
  await page.keyboard.insertText(counterFixtureCommand);
  await page.keyboard.press('Enter');
  await waitForCondition(() => capture.isStalled(page), 10_000, 'xterm parser did not enter the test stall.');
};

type RestoreSurface = {
  name: string;
  hide(page: Page): Promise<void>;
  restore(page: Page): Promise<void>;
};

const restoreSurfaces: readonly RestoreSurface[] = [
  {
    name: 'another terminal tab',
    hide: async (page) => {
      const tabs = page.locator('nav ul li');
      // Focus emulation keeps document visibility visible for native hiding, so exercise real tab visibility.
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
      await waitForCondition(
        async () => (await tabs.count()) === 2 && !(await capture.isActive(page)),
        10_000,
        'The new terminal tab did not deactivate the original terminal.'
      );
      expect(await capture.isActive(page)).toBe(false);
    },
    restore: async (page) => {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1');
      await waitForCondition(
        () => capture.isActive(page),
        5000,
        'Selecting the original tab did not reactivate its terminal.'
      );
    }
  },
  {
    name: 'the Settings surface',
    hide: async (page) => {
      const closeSettings = page.getByRole('button', {name: 'Close Settings'});
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
      await waitForCondition(() => closeSettings.isVisible(), 5000, 'The Settings surface did not open.');
      await waitForCondition(
        async () => (await capture.opacity(page)) === '0',
        5000,
        'Settings did not suppress terminal painting.'
      );
      expect(await closeSettings.isVisible()).toBe(true);
    },
    restore: async (page) => {
      const closeSettings = page.getByRole('button', {name: 'Close Settings'});
      await closeSettings.click();
      await waitForCondition(
        async () => (await closeSettings.count()) === 0 && (await capture.isActive(page)),
        5000,
        'Closing Settings did not return to the original terminal.'
      );
    }
  }
];

const switchAwayAndProduceWhileInactive = async (page: Page, isolatedHome: string, surface: RestoreSurface) => {
  await surface.hide(page);
  expect(await capture.opacity(page)).toBe('0');
  const startPath = path.join(isolatedHome, '.velocetty-hidden-start');
  const progressPath = path.join(isolatedHome, '.velocetty-hidden-progress');
  await fs.writeFile(startPath, 'start');
  await waitForCondition(
    () => fs.pathExists(progressPath),
    5000,
    `The PTY producer did not advance while ${surface.name} was active.`
  );
  expect(await capture.latestCounter(page)).toBe(39);
};

const switchBackToOriginal = async (page: Page, surface: RestoreSurface, readTransitionCount: () => number) => {
  const transitionsBeforeRestore = readTransitionCount();
  await surface.restore(page);
  expect(await capture.isExpiryPending(page)).toBe(true);
  expect(await capture.opacity(page)).toBe('0');
  expect(await capture.latestCounter(page)).toBe(39);
  return transitionsBeforeRestore;
};

const typeInputDuringRestore = async (page: Page) => {
  const inputCountBefore = await capture.inputCount(page);
  const inputStartedAt = Date.now();
  await page.locator('[data-e2e-restore-terminal="original"]').click();
  await page.keyboard.type(String.raw`printf "\nKEY-%s\n" OK`);
  await page.keyboard.press('Enter');
  await waitForCondition(
    async () => (await capture.inputCount(page)) > inputCountBefore,
    1000,
    'Terminal did not accept keyboard input during the restore hold.'
  );
  expect(Date.now() - inputStartedAt).toBeLessThan(1000);
  return inputStartedAt;
};

const assertRestoredOutput = async (
  page: Page,
  inputStartedAt: number,
  transitionsBeforeRestore: number,
  readTransitionCount: () => number
) => {
  await capture.release(page);
  await waitForCondition(
    async () => (await capture.opacity(page)) !== '0',
    10_000,
    'Terminal surface did not reveal after parsing.'
  );
  await waitForCondition(
    async () => (await capture.hasLine(page, 'RESTORE-END')) && (await capture.hasLine(page, 'KEY-OK')),
    10_000,
    'The continuing PTY producer or queued keyboard input did not finish.'
  );
  expect(await capture.isExpiryPending(page)).toBe(false);
  const visibleCounters: number[] = await capture.samples(page);
  expect(visibleCounters.length).toBeGreaterThan(0);
  // No render can interleave with these synchronous visibility checks.
  const polledSamples = await page.evaluate(() => {
    const state = globalThis.__velocettyRestoreCapture;
    if (!state) throw new Error('Missing restore probe.');
    const before = state.samples.length;
    state.syncSurface();
    state.syncSurface();
    return state.samples.length - before;
  });
  expect(polledSamples).toBe(0);
  expect(visibleCounters[0]).toBeGreaterThanOrEqual(49);
  expect(visibleCounters.every((value, index) => value >= (visibleCounters[index - 1] ?? 0))).toBe(true);
  expect(Date.now() - inputStartedAt).toBeLessThan(5000);
  expect(readTransitionCount()).toBeGreaterThan(transitionsBeforeRestore);
};

const runRestoreScenario = async (
  page: Page,
  isolatedHome: string,
  surface: RestoreSurface,
  readTransitionCount: () => number
) => {
  await waitForRendererReady(page, 20_000);
  expect(await page.evaluate(() => process.env.VELOCETTY_OUTPUT_DEBUG ?? '')).toBe('1');
  await startCounterFixture(page);
  await switchAwayAndProduceWhileInactive(page, isolatedHome, surface);
  const transitionsBeforeRestore = await switchBackToOriginal(page, surface, readTransitionCount);
  const inputStartedAt = await typeInputDuringRestore(page);
  await assertRestoredOutput(page, inputStartedAt, transitionsBeforeRestore, readTransitionCount);
};

for (const surface of restoreSurfaces) {
  restoreTest(
    `restores terminal output after hiding it behind ${surface.name}`,
    async () => {
      const isolated = await createIsolatedE2EEnvironment();
      let app: ElectronApplication | undefined;
      try {
        app = await launchPackagedApp(isolated);
        const page = await app.firstWindow({timeout: 10_000});
        const readTransitionCount = watchOutputTransitions(page);
        await runRestoreScenario(page, isolated.tempHome, surface, readTransitionCount);
      } finally {
        try {
          if (app) await closePackagedApp(app);
        } finally {
          await isolated.cleanup();
        }
      }
    },
    timeoutMs
  );
}
