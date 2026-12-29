/**
 * @file Drive the mounted PTY context pool through eviction, loss and visibility changes.
 * pool-launch.ts supplies the profile and pool-checks.ts verifies each named snapshot.
 * See docs/baud-to-the-bone-context-pool.md for the revision and renderer matrix.
 */
import assert from 'node:assert/strict';
import {withAcquisition} from './pool-acquisition';
import {withMounted} from './pool-mounted';
import {closeAndInspectPane, verifyCleanup, verifyPendingClose, type Cleanup} from './pool-cleanup';
import {challengeRecency, verifyRecency, type Recency} from './pool-recency';
import {readDriver, requireHardware, type Driver} from './pool-driver';
import {poolWriter, type PoolWriter} from './pool-evidence';
import {createRecorder, type Checkpoint, type Recorder, observeFailure, saveOutcome} from './pool-recorder';
import {loseContext, selectRecord} from './pool-commands';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {defaultPtyTimeouts} from './pty-options';
import {runProbe, type Probe} from './launch';
import {
  allPanesFitted,
  verifyCheckpoint,
  verifyCoveredPanes,
  verifyClosedPane,
  observeTabClose,
  observePendingRetryClose,
  selectNewPane,
  verifyCooldown,
  verifyReacquisition,
  verifyPressure,
  verifyPane,
  type ExpectedPane
} from './pool-checks';
import {poolLaunch, poolOptions, shellCommand} from './pool-launch';
import {hasFittedRows, panes, type PaneState} from './pool-probe';

const options = poolOptions(process.argv.slice(2));
const {cap, fallback, rounds, disableGPU, hardwareGPU, coalescedClose} = options;

async function waitForPanes(page: Page, count: number) {
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state.length === count && state.every((pane) => pane.records.length === 3);
    },
    10_000,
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

async function addPane(page: Page, expected: Map<string, ExpectedPane>, count: number) {
  await waitForPanes(page, count);
  const mounted = await panes(page);
  await selectNewPane(mounted, expected, {
    settle: async (uid) => {
      await settleLayout(page);
      await waitForCondition(() => hasFittedRows(page, uid), 5000, `Initial row fit did not settle for ${uid}`);
    },
    select: (target) => selectRecord(page, target)
  });
  return mounted;
}

async function focusPane(page: Page, index: number) {
  // Mouse selection starts on pointer down. Use xterm's real focus target to
  // change the active pane without intentionally clearing its selection.
  await page.locator('.term_wrapper textarea.xterm-helper-textarea').nth(index).focus();
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state[index]?.active;
    },
    5000,
    'Focus did not move'
  );
}

type RecordState = (name: string, mounted?: PaneState[]) => Promise<PaneState[]>;

async function simulateLoss(page: Page, record: RecordState) {
  const state = await panes(page);
  const target = state.find((pane) => pane.backend === 'webgl' && pane.visible && pane.hasContext);
  if (!target) throw new Error('No live WebGL context available for loss simulation');
  const isBackend = async (backend: string) => {
    const current = await panes(page);
    return current.some((pane) => pane.uid === target.uid && pane.backend === backend);
  };
  await withAcquisition(page, target.uid, async (read) => {
    await loseContext(page, target.uid);
    await waitForCondition(() => isBackend(fallback), 5000, 'Context loss did not detach WebGL');
    const lost = await record('context-lost');
    const failed = lost.find((pane) => pane.uid === target.uid);
    verifyCooldown(failed, fallback);
    await waitForCondition(() => isBackend('webgl'), 5000, 'Context not reacquired');
    const recovered = await record('reacquired');
    const owner = recovered.find((pane) => pane.uid === target.uid);
    if (owner) owner.acquisition = await read();
    verifyReacquisition(failed, owner);
  });
}

async function pressure(probe: Probe, record: RecordState, expected: Map<string, ExpectedPane>) {
  const {page, actual} = probe;
  for (const [index, name] of ['cap-minus-one', 'at-cap', 'over-cap'].entries()) {
    if (index > 0) await page.keyboard.press('Control+Shift+D');
    const mounted = await addPane(page, expected, index + 1);
    await record(name, mounted);
    // The evicted owner may have retried during the initial fit.
    verifyPressure(mounted, {cap, actual, fallback}, expected.keys().next().value);
  }
  if (actual === 'webgl') await simulateLoss(page, record);
}

type ClosePane = (uid: string, remaining: number) => Promise<void>;

function closeWithEvidence(probe: Probe, cleanup: Cleanup[]): ClosePane {
  return async (uid, remaining) => {
    const evidence = await closeAndInspectPane(probe.page, uid, async () => {
      await probe.page.keyboard.press('Control+Shift+W');
      await waitForPanes(probe.page, remaining);
    });
    cleanup.push(evidence);
    verifyCleanup(evidence, probe.actual === 'webgl');
  };
}

async function settleSurvivors(page: Page, owners: string[], reason: string) {
  await settleLayout(page);
  await waitForCondition(
    async () => allPanesFitted(await panes(page), owners),
    5000,
    `Split panes did not reach their proposed dimensions after ${reason}`
  );
}

async function cycleTab(page: Page, record: RecordState, expected: Map<string, ExpectedPane>, close: ClosePane) {
  await page.keyboard.press('Control+Shift+T');
  const mounted = await addPane(page, expected, 4);
  const hidden = await record('tab-hidden', mounted);
  verifyCoveredPanes(hidden);
  await page.keyboard.press('Control+1');
  await waitForCondition(
    async () => {
      const current = await panes(page);
      return current.slice(0, 3).every((pane) => pane.visible);
    },
    5000,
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
    5000,
    'Closing tab renderer did not become active'
  );
  await close(tab.uid, 3);
  const afterClose = await panes(page);
  await observeTabClose(owners, coalescedClose, {
    settle: () => settleSurvivors(page, owners, 'tab close'),
    record: (name) => record(name, afterClose)
  });
}

async function reopen(page: Page, record: RecordState, expected: Map<string, ExpectedPane>, close: ClosePane) {
  const state = await panes(page);
  const closing = state.find((pane) => pane.active)?.uid;
  if (!closing) throw new Error('Closing pane missing');
  await close(closing, 2);
  await settleLayout(page);
  const closed = await record('pane-closed');
  verifyClosedPane(closed, closing);
  await page.keyboard.press('Control+Shift+D');
  const mounted = await addPane(page, expected, 3);
  await record('pane-reopened', mounted);
}

async function cycleFocus(page: Page, record: RecordState) {
  for (let round = 0; round < rounds; round++) {
    for (let index = 0; index < 3; index++) await focusPane(page, index);
    await record(`cycle-${round}`);
  }
}

async function closePendingRetry(page: Page, cleanup: Cleanup[], record: RecordState) {
  const current = await panes(page);
  const active = current.find((pane) => pane.active);
  assert.ok(active, 'No active split to close');
  const matches = async (check: (pane: PaneState) => boolean) => {
    const mounted = await panes(page);
    return mounted.some((pane) => pane.uid === active.uid && pane.active && check(pane));
  };
  await waitForCondition(() => matches((pane) => pane.hasContext), 5000, 'Closing split did not acquire WebGL');
  await loseContext(page, active.uid);
  await waitForCondition(
    () => matches((pane) => pane.retryPending && pane.backend === fallback),
    5000,
    'No pending loss retry'
  );
  const result = await closeAndInspectPane(
    page,
    active.uid,
    async () => {
      await page.keyboard.press('Control+Shift+W');
      await waitForPanes(page, 2);
    },
    true
  );
  cleanup.push(result);
  verifyPendingClose(result);
  await observePendingRetryClose(current, active.uid, {
    settle: (owners) => settleSurvivors(page, owners, 'pending retry closure'),
    record
  });
}

type RunState = {
  cleanup: Cleanup[];
  driver?: Driver;
  recency?: Recency;
  checkpoints: Checkpoint[];
  expected: Map<string, ExpectedPane>;
};

function poolReport({build, actual}: Probe, {driver, recency, cleanup, checkpoints, expected}: RunState) {
  return {
    build,
    actual,
    cap,
    fallback,
    disableGPU,
    hardwareGPU,
    driver,
    recency,
    cleanup,
    coalescedClose,
    rounds,
    shellCommand,
    expected: [...expected.values()],
    checkpoints
  };
}

async function driveScenario(probe: Probe, capture: Recorder, state: RunState) {
  const {page, actual} = probe;
  const {cleanup, checkpoints, expected} = state;
  const close = closeWithEvidence(probe, cleanup);
  const record: RecordState = async (name, mounted) => {
    const checkpoint = await capture(name, mounted);
    checkpoints.push(checkpoint);
    verifyCheckpoint(checkpoint, {cap, actual, fallback}, expected);
    return checkpoint.panes;
  };
  if (actual === 'webgl') {
    state.driver = await readDriver(probe);
    if (hardwareGPU) requireHardware(state.driver);
  }
  await pressure(probe, record, expected);
  await cycleTab(page, record, expected, close);
  await reopen(page, record, expected, close);
  await cycleFocus(page, record);
  if (actual === 'webgl') {
    state.recency = await withMounted(page, challengeRecency);
    verifyRecency(state.recency);
    assert.ok(
      cleanup.some((sample) => sample.owned),
      'No live owner checked at closure'
    );
  }
  const [first] = await record('final');
  const owner = expected.get(first.uid);
  assert.ok(owner, 'Unknown final pane');
  assert.throws(() => verifyPane({...first, records: first.records.slice(1)}, owner), /PTY record/);
  assert.throws(() => verifyPane({...first, selection: ''}, owner), /Lost selection/);
  assert.throws(() => verifyCleanup({...cleanup[0], retryPending: true}, actual === 'webgl'), /retry timer/);
  if (actual === 'webgl') await closePendingRetry(page, cleanup, record);
}

async function runPool(probe: Probe, capture: Recorder, writer: PoolWriter) {
  const state: RunState = {cleanup: [], checkpoints: [], expected: new Map()};
  const {page, actual} = probe;
  try {
    await driveScenario(probe, capture, state);
    await saveOutcome(writer, poolReport(probe, state));
    console.log(JSON.stringify({actual, cap, checkpoints: state.checkpoints.map(({name, webgl}) => ({name, webgl}))}));
  } catch (error) {
    const observation = await observeFailure(() => panes(page));
    await saveOutcome(writer, poolReport(probe, state), {...observation, error});
    throw error;
  }
}

await runProbe(
  options,
  (probe) => {
    const writer = poolWriter(probe.page, probe.destination);
    const capture = createRecorder(
      {read: () => panes(probe.page), wait: waitForCondition, cap, actual: probe.actual},
      writer
    );
    return runPool(probe, capture, writer);
  },
  poolLaunch(options)
);
