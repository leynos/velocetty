/**
 * @file Packaged Electron regression for hidden terminal output recovery.
 * Usage: Prepare a packaged app, then run with RUN_E2E=1.
 */
import {once} from 'node:events';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ConsoleMessage, ElectronApplication, Page} from 'playwright';
import fs from 'fs-extra';
import {OUTPUT_LOG_INTERVAL_MS} from '../../app/runtime/output-diagnostics';
import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';
import {capture, waitForCondition} from './terminal-restore-probe';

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

type TerminalOutputLog = {
  kind?: string;
  transition?: string;
  category?: string;
  operation?: string;
  outcome?: string;
  latencyMs?: number;
  outcomes?: {revealed: number; timeout: number; closed: number};
  latency?: {count: number; totalMs: number; maxMs: number};
  pauses?: number;
  resumes?: number;
  reapplies?: number;
  invalidPayloads?: number;
  outOfRangeAcks?: number;
  suppressedInfoLogs?: number;
  suppressedWarningLogs?: number;
  suppressedBarrierSpans?: number;
};

const captureOutputLog = (message: ConsoleMessage, eventCaptures: Array<Promise<TerminalOutputLog>>) => {
  if (!message.text().startsWith('[terminal-output]')) return false;
  const eventHandle = message.args()[1];
  eventCaptures.push(
    eventHandle.jsonValue().then((event) => {
      // SAFETY: both terminal-output loggers pass their event as the second console argument.
      return event as TerminalOutputLog;
    })
  );
  return true;
};

const watchRendererOutputLogs = (page: Page) => {
  let count = 0;
  const eventCaptures: Array<Promise<TerminalOutputLog>> = [];
  page.on('console', (message) => {
    if (captureOutputLog(message, eventCaptures)) count += 1;
  });
  return {
    count: () => count,
    read: () => Promise.all(eventCaptures)
  };
};

const watchMainOutputLogs = (app: ElectronApplication) => {
  const eventCaptures: Array<Promise<TerminalOutputLog>> = [];
  app.on('console', (message) => captureOutputLog(message, eventCaptures));
  return {read: () => Promise.all(eventCaptures)};
};

const initialRestoreModel = () => ({
  outcomes: {revealed: 0, timeout: 0, closed: 0},
  latency: {count: 0, totalMs: 0, maxMs: 0}
});
function recordOutcome(rendererModel: ReturnType<typeof initialRestoreModel>, event: TerminalOutputLog) {
  switch (event.kind) {
    case 'revealed':
    case 'timeout':
    case 'closed': {
      break;
    }
    default: {
      return;
    }
  }

  rendererModel.outcomes[event.kind] += 1;
  if (event.kind !== 'closed') {
    const latencyMs = Number.isFinite(event.latencyMs)
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(event.latencyMs ?? 0, 0))
      : 0;
    rendererModel.latency.count += 1;
    rendererModel.latency.totalMs = Math.min(Number.MAX_SAFE_INTEGER, rendererModel.latency.totalMs + latencyMs);
    rendererModel.latency.maxMs = Math.max(rendererModel.latency.maxMs, latencyMs);
  }
}

type MainSummaryLog = TerminalOutputLog & {
  kind: 'summary';
  pauses: number;
  resumes: number;
  reapplies: number;
  invalidPayloads: number;
  outOfRangeAcks: number;
  suppressedInfoLogs: number;
  suppressedWarningLogs: number;
  suppressedBarrierSpans: number;
};

const isMainSummary = (event: TerminalOutputLog): event is MainSummaryLog =>
  event.kind === 'summary' &&
  event.pauses !== undefined &&
  event.resumes !== undefined &&
  event.reapplies !== undefined &&
  event.invalidPayloads !== undefined &&
  event.outOfRangeAcks !== undefined &&
  event.suppressedInfoLogs !== undefined &&
  event.suppressedWarningLogs !== undefined &&
  event.suppressedBarrierSpans !== undefined;
const isSuccessfulBarrier = (event: TerminalOutputLog) =>
  event.operation === 'session-output-barrier' && event.outcome === 'barrier-emitted';

const assertMainSummaryMatchesTrace = (event: MainSummaryLog, priorEvents: TerminalOutputLog[]) => {
  const visibleInfoEvents = priorEvents.filter(
    (prior) => prior.transition === 'paused' || prior.transition === 'resumed'
  );
  const visibleReapplications = priorEvents.filter((prior) => prior.transition === 'reapplied');
  const visibleWarnings = priorEvents.filter(
    (prior) => prior.category === 'invalid-payload' || prior.category === 'out-of-range-ack'
  );
  expect(event.pauses + event.resumes).toBe(visibleInfoEvents.length + event.suppressedInfoLogs);
  expect(event.reapplies).toBe(visibleReapplications.length);
  expect(event.invalidPayloads + event.outOfRangeAcks).toBe(visibleWarnings.length + event.suppressedWarningLogs);
  expect(Number.isSafeInteger(event.suppressedBarrierSpans)).toBe(true);
  expect(event.suppressedBarrierSpans).toBeGreaterThanOrEqual(0);
};

const assertRendererTelemetryMatchesTrace = (rendererEvents: TerminalOutputLog[]) => {
  const rendererModel = initialRestoreModel();
  const rendererSummaryCount = rendererEvents.filter((event) => event.kind === 'summary').length;
  expect(rendererSummaryCount).toBeGreaterThan(0);

  rendererEvents.forEach((event) => {
    recordOutcome(rendererModel, event);
    if (event.kind !== 'summary') return;
    expect(event.outcomes).toEqual(rendererModel.outcomes);
    expect(event.latency).toEqual(rendererModel.latency);
  });
};

const assertMainTelemetryMatchesTrace = (mainEvents: TerminalOutputLog[]) => {
  const barrierIndex = mainEvents.findIndex((event) => isSuccessfulBarrier(event));
  expect(barrierIndex).toBeGreaterThanOrEqual(0);

  const summaries = mainEvents.flatMap((event, index) =>
    isMainSummary(event) ? [{event, priorEvents: mainEvents.slice(0, index)}] : []
  );
  expect(summaries.length).toBeGreaterThan(0);
  summaries.forEach(({event, priorEvents}) => assertMainSummaryMatchesTrace(event, priorEvents));
  expect(summaries.some(({priorEvents}) => priorEvents.some((event) => isSuccessfulBarrier(event)))).toBe(true);
};

const assertPackagedTelemetryMatchesTrace = async (
  rendererLogs: ReturnType<typeof watchRendererOutputLogs>,
  mainLogs: ReturnType<typeof watchMainOutputLogs>
) => {
  const [rendererEvents, mainEvents] = await Promise.all([rendererLogs.read(), mainLogs.read()]);
  assertRendererTelemetryMatchesTrace(rendererEvents);
  assertMainTelemetryMatchesTrace(mainEvents);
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

type RestoreScenario = {
  page: Page;
  isolatedHome: string;
  surface: RestoreSurface;
  rendererLogs: ReturnType<typeof watchRendererOutputLogs>;
  mainLogs: ReturnType<typeof watchMainOutputLogs>;
};

const runRestoreScenario = async ({page, isolatedHome, surface, rendererLogs, mainLogs}: RestoreScenario) => {
  await waitForRendererReady(page, 20_000);
  expect(await page.evaluate(() => process.env.VELOCETTY_OUTPUT_DEBUG ?? '')).toBe('1');
  await startCounterFixture(page);
  await switchAwayAndProduceWhileInactive(page, isolatedHome, surface);
  // Let a prior summary's rate limit expire so the restore barrier can report one.
  await new Promise((resolve) => setTimeout(resolve, OUTPUT_LOG_INTERVAL_MS + 50));
  const transitionsBeforeRestore = await switchBackToOriginal(page, surface, rendererLogs.count);
  const inputStartedAt = await typeInputDuringRestore(page);
  await assertRestoredOutput(page, inputStartedAt, transitionsBeforeRestore, rendererLogs.count);
  await assertPackagedTelemetryMatchesTrace(rendererLogs, mainLogs);
};

for (const surface of restoreSurfaces) {
  restoreTest(
    `restores terminal output after hiding it behind ${surface.name}`,
    async () => {
      const isolated = await createIsolatedE2EEnvironment();
      let app: ElectronApplication | undefined;
      try {
        app = await launchPackagedApp(isolated);
        const mainLogs = watchMainOutputLogs(app);
        const page = await app.firstWindow({timeout: 10_000});
        const rendererLogs = watchRendererOutputLogs(page);
        await runRestoreScenario({page, isolatedHome: isolated.tempHome, surface, rendererLogs, mainLogs});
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
