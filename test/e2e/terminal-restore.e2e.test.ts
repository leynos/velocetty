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

const shouldRun = process.env.RUN_E2E === '1' && process.platform !== 'win32';
const restoreTest = shouldRun ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 45_000 : 30_000;

interface CapturedTerminal {
  element?: HTMLElement;
  parser: {registerOscHandler: (id: number, handler: () => Promise<boolean>) => {dispose: () => void}};
  buffer: {
    active: {
      length: number;
      getLine: (index: number) => {translateToString: (trimRight: boolean) => string} | undefined;
    };
  };
  onRender: (listener: () => void) => {dispose: () => void};
  onData: (listener: (data: string) => void) => {dispose: () => void};
}

interface RestoreCapture {
  stalled: boolean;
  release: (() => void) | null;
  samples: number[];
  inputCount: number;
  hasBeenInactive: boolean;
  syncSurface: (() => void) | null;
  terminal: CapturedTerminal | null;
}

declare global {
  var __velocettyRestoreCapture: RestoreCapture | undefined;
}

interface RestoreProbe {
  install(page: Page): Promise<void>;
  isStalled(page: Page): Promise<boolean>;
  isActive(page: Page): Promise<boolean>;
  release(page: Page): Promise<void>;
  samples(page: Page): Promise<number[]>;
  inputCount(page: Page): Promise<number>;
  opacity(page: Page): Promise<string>;
  latestCounter(page: Page): Promise<number>;
  hasLine(page: Page, expected: 'RESTORE-END' | 'KEY-OK'): Promise<boolean>;
}

const capture = {
  install: (page) =>
    page.evaluate(() => {
      type Fiber = {stateNode?: unknown; return?: Fiber | null};
      const root = document.querySelector('.term_wrapper');
      if (!root) throw new Error('Terminal wrapper was not mounted.');
      const fiberKey = Object.getOwnPropertyNames(root).find((key) => key.startsWith('__reactFiber$'));
      if (!fiberKey) throw new Error('Terminal wrapper has no React fiber.');
      let fiber: unknown = Object.getOwnPropertyDescriptor(root, fiberKey)?.value;
      let terminal: CapturedTerminal | undefined;
      for (let depth = 0; depth < 80 && fiber; depth += 1) {
        if (!(fiber instanceof Object)) break;
        // SAFETY: React fiber values expose a `return` and optional state node.
        const node = fiber as Fiber;
        const stateNode = node.stateNode;
        if (stateNode instanceof Object && 'term' in stateNode) {
          // SAFETY: The terminal component stores its xterm instance on the mounted state node.
          const candidate = stateNode.term as CapturedTerminal | undefined;
          if (candidate) {
            terminal = candidate;
            break;
          }
        }
        fiber = node.return;
      }
      if (!terminal) throw new Error('Mounted xterm instance was not found.');
      const capturedTerminal = terminal;
      if (!capturedTerminal.element?.parentElement) throw new Error('Mounted xterm element was not found.');
      capturedTerminal.element.dataset.e2eRestoreTerminal = 'original';

      const state: RestoreCapture = {
        stalled: false,
        release: null,
        samples: [],
        inputCount: 0,
        hasBeenInactive: false,
        syncSurface: null,
        terminal: capturedTerminal
      };
      globalThis.__velocettyRestoreCapture = state;
      const readCounter = () => {
        const active = capturedTerminal.buffer.active;
        for (let index = active.length - 1; index >= 0; index -= 1) {
          const line = active.getLine(index)?.translateToString(true) ?? '';
          const match = /^COUNTER-(\d{6})$/.exec(line.trim());
          if (match) return Number(match[1]);
        }
        return -1;
      };
      const recordVisibleCounter = (surface: HTMLElement | null) => {
        if (!surface) {
          state.hasBeenInactive = true;
          return;
        }
        const isActive = surface.closest('.term_active') !== null;
        if (!isActive) {
          state.hasBeenInactive = true;
          return;
        }
        if (!state.hasBeenInactive) return;
        if (!surface.isConnected) return;
        if (surface.style.opacity === '0') return;
        const counter = readCounter();
        if (counter >= 0) state.samples.push(counter);
      };
      let observedSurface: HTMLElement | null = null;
      let observer: MutationObserver | undefined;
      const observeSurface = (surface: HTMLElement | null) => {
        if (surface === observedSurface) return;
        observer?.disconnect();
        observedSurface = surface;
        if (!surface) return;
        observer = new MutationObserver(syncSurface);
        observer.observe(surface, {attributes: true, attributeFilter: ['style']});
      };
      function syncSurface() {
        const surface = capturedTerminal.element?.parentElement ?? null;
        observeSurface(surface);
        recordVisibleCounter(surface);
      }
      state.syncSurface = syncSurface;
      capturedTerminal.onRender(syncSurface);
      syncSurface();
      capturedTerminal.onData(() => {
        state.inputCount += 1;
      });
      capturedTerminal.parser.registerOscHandler(
        316,
        () =>
          new Promise<boolean>((resolve) => {
            state.stalled = true;
            state.release = () => resolve(true);
          })
      );
    }),
  isStalled: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.stalled === true),
  isActive: (page) =>
    page.evaluate(() => {
      const state = globalThis.__velocettyRestoreCapture;
      state?.syncSurface?.();
      const surface = state?.terminal?.element?.parentElement;
      return surface ? surface.closest('.term_active') !== null : false;
    }),
  release: (page) =>
    page.evaluate(() => {
      globalThis.__velocettyRestoreCapture?.release?.();
    }),
  samples: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.samples ?? []),
  inputCount: (page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.inputCount ?? 0),
  opacity: (page) =>
    page.evaluate(() => {
      const state = globalThis.__velocettyRestoreCapture;
      state?.syncSurface?.();
      return state?.terminal?.element?.parentElement?.style.opacity ?? '';
    }),
  latestCounter: (page) =>
    page.evaluate(() => {
      const terminal = globalThis.__velocettyRestoreCapture?.terminal;
      const active = terminal?.buffer.active;
      if (!active) return -1;
      for (let index = active.length - 1; index >= 0; index -= 1) {
        const line = active.getLine(index)?.translateToString(true) ?? '';
        const match = /^COUNTER-(\d{6})$/.exec(line.trim());
        if (match) return Number(match[1]);
      }
      return -1;
    }),
  hasLine: (page, expected) =>
    page.evaluate((sentinel) => {
      const terminal = globalThis.__velocettyRestoreCapture?.terminal;
      const active = terminal?.buffer.active;
      if (!active) return false;
      for (let index = active.length - 1; index >= 0; index -= 1) {
        if (active.getLine(index)?.translateToString(true).trim() === sentinel) return true;
      }
      return false;
    }, expected)
} satisfies RestoreProbe;

const waitForCondition = async (condition: () => Promise<boolean>, timeout: number, message: string) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
};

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

const switchAwayAndProduceWhileInactive = async (page: Page, isolatedHome: string) => {
  const tabs = page.locator('nav ul li');
  // Focus emulation keeps document visibility visible for a native hidden window; use the app tab shortcuts here.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
  await waitForCondition(
    async () => (await tabs.count()) === 2 && !(await capture.isActive(page)),
    10_000,
    'The new terminal tab did not deactivate the original terminal.'
  );
  expect(await capture.opacity(page)).toBe('0');
  const startPath = path.join(isolatedHome, '.velocetty-hidden-start');
  const progressPath = path.join(isolatedHome, '.velocetty-hidden-progress');
  await fs.writeFile(startPath, 'start');
  await waitForCondition(
    () => fs.pathExists(progressPath),
    5000,
    'The PTY producer did not advance while its terminal tab was inactive.'
  );
  expect(await capture.isActive(page)).toBe(false);
  expect(await capture.latestCounter(page)).toBe(39);
};

const switchBackToOriginal = async (page: Page, readTransitionCount: () => number) => {
  const transitionsBeforeRestore = readTransitionCount();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1');
  await waitForCondition(
    () => capture.isActive(page),
    5000,
    'Selecting the original tab did not reactivate its terminal.'
  );
  await waitForCondition(
    () => Promise.resolve(readTransitionCount() > transitionsBeforeRestore),
    5000,
    'Renderer did not report a terminal restore transition.'
  );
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
  expect(await capture.opacity(page)).toBe('0');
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
  const visibleCounters: number[] = await capture.samples(page);
  expect(visibleCounters.length).toBeGreaterThan(0);
  expect(visibleCounters[0]).toBeGreaterThanOrEqual(49);
  expect(visibleCounters.every((value, index) => value >= (visibleCounters[index - 1] ?? 0))).toBe(true);
  expect(Date.now() - inputStartedAt).toBeLessThan(5000);
  expect(readTransitionCount()).toBeGreaterThan(transitionsBeforeRestore);
};

const runRestoreScenario = async (page: Page, isolatedHome: string, readTransitionCount: () => number) => {
  await waitForRendererReady(page, 20_000);
  expect(await page.evaluate(() => process.env.VELOCETTY_OUTPUT_DEBUG ?? '')).toBe('1');
  await startCounterFixture(page);
  await switchAwayAndProduceWhileInactive(page, isolatedHome);
  const transitionsBeforeRestore = await switchBackToOriginal(page, readTransitionCount);
  const inputStartedAt = await typeInputDuringRestore(page);
  await assertRestoredOutput(page, inputStartedAt, transitionsBeforeRestore, readTransitionCount);
};

restoreTest(
  'restores a hidden terminal after ordered parsing catches up',
  async () => {
    const isolated = await createIsolatedE2EEnvironment();
    let app: ElectronApplication | undefined;
    try {
      app = await launchPackagedApp(isolated);
      const page = await app.firstWindow({timeout: 10_000});
      const readTransitionCount = watchOutputTransitions(page);
      await runRestoreScenario(page, isolated.tempHome, readTransitionCount);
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
