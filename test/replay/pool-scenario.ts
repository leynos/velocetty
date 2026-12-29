/**
 * @file Drive the mounted PTY context pool through renderer and visibility changes.
 *
 * `context-pool.ts` supplies launch options and a live `Probe`; this module owns
 * scenario sequencing through `runPoolScenario`. Checkpoint assertions live in
 * `pool-verification.ts`; report construction and evidence writes stay in
 * `pool-report.ts` and `pool-recorder.ts`.
 */
import assert from 'node:assert/strict';
import {withAcquisition} from './pool-acquisition';
import {closePaneAndInspectResources, verifyCleanup, verifyPendingClose, type Cleanup} from './pool-cleanup';
import {runRecencyChallenge, verifyRecency} from './pool-recency';
import {readDriver, requireHardware} from './pool-driver';
import type {PoolWriter} from './pool-evidence';
import {runWithEvidence, type Recorder} from './pool-recorder';
import {loseContext, selectRecord, synchronizeOwnerAndReadPoolHandle} from './pool-commands';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {defaultPtyTimeouts} from './pty-options';
import type {Probe} from './launch';
import {
  allPanesFitted,
  verifyCheckpoint,
  verifyCoveredPanes,
  verifyClosedPane,
  observeTabClose,
  observePendingRetryClose,
  selectNewPane,
  recoveryTarget,
  verifyCooldown,
  verifyReacquisition,
  verifyPressure,
  type ExpectedPane
} from './pool-checks';
import type {PoolOptions, PoolTimeouts} from './pool-options';
import {poolReport, type PoolRunState} from './pool-report';
import {hasFittedRows, panes, type PaneState} from './pool-probe';
import {verifyFinalCheckpoint, verifyLiveOwnerWasChecked} from './pool-verification';

type RecordState = (name: string, mounted?: PaneState[]) => Promise<PaneState[]>;
type ClosePane = (uid: string, remaining: number) => Promise<void>;
type CycleTabRequest = {
  page: Page;
  record: RecordState;
  expected: Map<string, ExpectedPane>;
  close: ClosePane;
  options: PoolOptions;
};
type ReopenRequest = {
  page: Page;
  record: RecordState;
  expected: Map<string, ExpectedPane>;
  close: ClosePane;
  timeouts: PoolTimeouts;
};
type ClosePendingRetryRequest = {
  page: Page;
  cleanup: Cleanup[];
  record: RecordState;
  fallback: string;
  timeouts: PoolTimeouts;
};

async function waitForPanes(page: Page, count: number, timeoutMs: number) {
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state.length === count && state.every((pane) => pane.records.length === 3);
    },
    timeoutMs,
    `Expected ${count} panes with PTY output`
  );
}

async function settleLayout(page: Page) {
  // Let the ResizeObserver schedule the fit before waiting its debounce.
  await page.evaluate(async (delay) => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, defaultPtyTimeouts.fitDebounceMs);
}

async function addPane(page: Page, expected: Map<string, ExpectedPane>, count: number, timeouts: PoolTimeouts) {
  await waitForPanes(page, count, timeouts.paneOutputMs);
  const mounted = await panes(page);
  await selectNewPane(mounted, expected, {
    settle: async (uid) => {
      await settleLayout(page);
      await waitForCondition(
        () => hasFittedRows(page, uid),
        timeouts.conditionMs,
        `Initial row fit did not settle for ${uid}`
      );
    },
    select: (target) => selectRecord(page, target)
  });
  return mounted;
}

async function focusPane(page: Page, index: number, timeouts: PoolTimeouts) {
  // Mouse selection starts on pointer down. Use xterm's real focus target to
  // change the active pane without intentionally clearing its selection.
  await page.locator('.term_wrapper textarea.xterm-helper-textarea').nth(index).focus();
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state[index]?.active;
    },
    timeouts.conditionMs,
    'Focus did not move'
  );
}

async function simulateLoss(page: Page, record: RecordState, options: PoolOptions) {
  const state = await panes(page);
  const target = recoveryTarget(state, options.cap);
  const isBackend = async (backend: string) => {
    const current = await panes(page);
    return current.some((pane) => pane.uid === target.uid && pane.backend === backend);
  };
  await withAcquisition(page, target.uid, async (read) => {
    await loseContext(page, target.uid);
    await waitForCondition(
      () => isBackend(options.fallback),
      options.timeouts.conditionMs,
      'Context loss did not detach WebGL'
    );
    const lost = await record('context-lost');
    const failed = lost.find((pane) => pane.uid === target.uid);
    verifyCooldown(failed, options.fallback);
    await waitForCondition(() => isBackend('webgl'), options.timeouts.conditionMs, 'Context not reacquired');
    const recovered = await record('reacquired');
    const owner = recovered.find((pane) => pane.uid === target.uid);
    if (owner) owner.acquisition = await read();
    verifyReacquisition(failed, owner);
  });
}

async function pressure(probe: Probe, record: RecordState, expected: Map<string, ExpectedPane>, options: PoolOptions) {
  const {page, actual} = probe;
  for (const [index, name] of ['cap-minus-one', 'at-cap', 'over-cap'].entries()) {
    if (index > 0) await page.keyboard.press('Control+Shift+D');
    const mounted = await addPane(page, expected, index + 1, options.timeouts);
    await record(name, mounted);
    // The evicted owner may have retried during the initial fit.
    verifyPressure(mounted, {cap: options.cap, actual, fallback: options.fallback}, expected.keys().next().value);
    if (actual === 'webgl' && name === 'at-cap') await simulateLoss(page, record, options);
  }
}

function closeWithEvidence(probe: Probe, cleanup: Cleanup[], timeouts: PoolTimeouts): ClosePane {
  return async (uid, remaining) => {
    const pools = await synchronizeOwnerAndReadPoolHandle(probe.page);
    try {
      const evidence = await closePaneAndInspectResources({
        page: probe.page,
        uid,
        pools,
        close: async () => {
          await probe.page.keyboard.press('Control+Shift+W');
          await waitForPanes(probe.page, remaining, timeouts.paneOutputMs);
        }
      });
      cleanup.push(evidence);
      verifyCleanup(evidence, probe.actual === 'webgl');
    } finally {
      await pools.dispose();
    }
  };
}

async function settleSurvivors(page: Page, owners: string[], reason: string, timeouts: PoolTimeouts) {
  await settleLayout(page);
  await waitForCondition(
    async () => allPanesFitted(await panes(page), owners),
    timeouts.conditionMs,
    `Split panes did not reach their proposed dimensions after ${reason}`
  );
}

async function cycleTab({page, record, expected, close, options}: CycleTabRequest) {
  await page.keyboard.press('Control+Shift+T');
  const mounted = await addPane(page, expected, 4, options.timeouts);
  const hidden = await record('tab-hidden', mounted);
  verifyCoveredPanes(hidden);
  await page.keyboard.press('Control+1');
  await waitForCondition(
    async () => {
      const current = await panes(page);
      return current.slice(0, 3).every((pane) => pane.visible);
    },
    options.timeouts.conditionMs,
    'Split panes did not become visible'
  );
  await settleLayout(page);
  const restored = await record('tab-restored');
  const owners = restored.filter((pane) => pane.visible).map((pane) => pane.uid);
  assert.equal(owners.length, 3, 'Expected three surviving split panes');
  const tab = restored.find((pane) => !pane.visible);
  assert.ok(tab, 'Missing covered tab');
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => {
      const state = await panes(page);
      const current = state.find((pane) => pane.uid === tab.uid);
      return Boolean(current?.active && current.visible && current.backend === options.renderer);
    },
    options.timeouts.conditionMs,
    'Closing tab renderer did not become active'
  );
  await close(tab.uid, 3);
  const afterClose = await panes(page);
  await observeTabClose(owners, options.coalescedClose, {
    settle: () => settleSurvivors(page, owners, 'tab close', options.timeouts),
    record: (name) => record(name, afterClose)
  });
}

async function reopen({page, record, expected, close, timeouts}: ReopenRequest) {
  const state = await panes(page);
  const closing = state.find((pane) => pane.active)?.uid;
  if (!closing) throw new Error('Closing pane missing');
  await close(closing, 2);
  await settleLayout(page);
  const closed = await record('pane-closed');
  verifyClosedPane(closed, closing);
  await page.keyboard.press('Control+Shift+D');
  const mounted = await addPane(page, expected, 3, timeouts);
  await record('pane-reopened', mounted);
}

async function cycleFocus(page: Page, record: RecordState, rounds: number, timeouts: PoolTimeouts) {
  for (let round = 0; round < rounds; round++) {
    for (let index = 0; index < 3; index++) await focusPane(page, index, timeouts);
    await record(`cycle-${round}`);
  }
}

async function closePendingRetry({page, cleanup, record, fallback, timeouts}: ClosePendingRetryRequest) {
  const current = await panes(page);
  // The recency challenge may evict the focused pane. Focus a live owner
  // rather than waiting for a passive retry to displace one.
  const index = current.findIndex((pane) => pane.visible && pane.hasContext);
  assert.ok(index !== -1, 'No live WebGL split to close');
  await focusPane(page, index, timeouts);
  const active = current[index];
  const matches = async (check: (pane: PaneState) => boolean) => {
    const mounted = await panes(page);
    return mounted.some((pane) => pane.uid === active.uid && pane.active && check(pane));
  };
  await waitForCondition(
    () => matches((pane) => pane.hasContext),
    timeouts.conditionMs,
    'Closing split did not acquire WebGL'
  );
  await loseContext(page, active.uid);
  await waitForCondition(
    () => matches((pane) => pane.retryPending && pane.backend === fallback),
    timeouts.conditionMs,
    'No pending loss retry'
  );
  const pools = await synchronizeOwnerAndReadPoolHandle(page);
  try {
    const result = await closePaneAndInspectResources({
      page,
      uid: active.uid,
      pools,
      close: async () => {
        await page.keyboard.press('Control+Shift+W');
        await waitForPanes(page, 2, timeouts.paneOutputMs);
      },
      pending: true
    });
    cleanup.push(result);
    verifyPendingClose(result);
    await observePendingRetryClose(current, active.uid, {
      settle: (owners) => settleSurvivors(page, owners, 'pending retry closure', timeouts),
      record
    });
  } finally {
    await pools.dispose();
  }
}

type CheckpointRecorderRequest = {
  capture: Recorder;
  state: PoolRunState;
  actual: Probe['actual'];
  options: PoolOptions;
};

function checkpointRecorder({capture, state, actual, options}: CheckpointRecorderRequest): RecordState {
  return async (name, mounted) => {
    const checkpoint = await capture(name, mounted);
    state.checkpoints.push(checkpoint);
    verifyCheckpoint(checkpoint, {cap: options.cap, actual, fallback: options.fallback}, state.expected);
    return checkpoint.panes;
  };
}

async function inspectDriver(probe: Probe, state: PoolRunState, options: PoolOptions) {
  if (probe.actual !== 'webgl') return;
  state.driver = await readDriver(probe);
  if (options.hardwareGPU) requireHardware(state.driver);
}

async function driveScenario(probe: Probe, capture: Recorder, state: PoolRunState, options: PoolOptions) {
  const {page, actual} = probe;
  const {cleanup, expected} = state;
  const close = closeWithEvidence(probe, cleanup, options.timeouts);
  const record = checkpointRecorder({capture, state, actual, options});
  await inspectDriver(probe, state, options);

  await pressure(probe, record, expected, options);
  await cycleTab({page, record, expected, close, options});
  await reopen({page, record, expected, close, timeouts: options.timeouts});
  await cycleFocus(page, record, options.rounds, options.timeouts);
  if (actual === 'webgl') {
    state.recency = await runRecencyChallenge(page, options.timeouts.recencyChallengeMs);
    verifyRecency(state.recency);
    verifyLiveOwnerWasChecked(state);
  }
  await verifyFinalCheckpoint({record, state, actual});
  if (actual === 'webgl') {
    await closePendingRetry({page, cleanup, record, fallback: options.fallback, timeouts: options.timeouts});
  }
}

/** Example: run the pool workload with the launch options selected at entry. */
export async function runPoolScenario(probe: Probe, capture: Recorder, writer: PoolWriter, options: PoolOptions) {
  const state: PoolRunState = {cleanup: [], checkpoints: [], expected: new Map()};
  await runWithEvidence({
    writer,
    run: () => driveScenario(probe, capture, state, options),
    read: () => panes(probe.page),
    report: () => poolReport(probe, state, options)
  });
  return state;
}
