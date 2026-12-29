/**
 * @file Drive the mounted PTY context pool through eviction, loss and visibility changes.
 * pool-launch.ts supplies the profile and pool-checks.ts verifies each named snapshot.
 * See docs/baud-to-the-bone-context-pool.md for the revision and renderer matrix.
 */
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {defaultPtyTimeouts} from './pty-options';
import {runProbe, type Probe} from './launch';
import {
  expectedPane,
  selectNewPane,
  verifyCooldown,
  verifyReacquisition,
  verifyPressure,
  verifyPane,
  verifyPool,
  type ExpectedPane
} from './pool-checks';
import {poolLaunch, poolOptions, shellCommand} from './pool-launch';
import {hasFittedRows, loseContext, panes, selectRecord, type PaneState} from './pool-probe';

type Checkpoint = {name: string; mounted?: PaneState[]; panes: PaneState[]; webgl: number; picture: string};
const options = poolOptions(process.argv.slice(2));
const {cap, fallback, rounds, disableGPU} = options;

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
    select: (uid) => selectRecord(page, uid)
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

async function checkpointPanes(page: Page, name: string, actual: string) {
  let state = await panes(page);
  if (actual !== 'webgl' || name === 'context-lost') return state;
  // Visibility updates precede renderer retries. Keep the exact first sample
  // that reaches capacity, rejecting excess ownership even during the wait.
  const ready = () => {
    const slots = state.filter((pane) => pane.backend === 'webgl').length;
    const visible = state.filter((pane) => pane.visible).length;
    return slots >= Math.min(visible, cap);
  };
  if (!ready())
    await waitForCondition(
      async () => {
        state = await panes(page);
        return ready();
      },
      5000,
      `WebGL capacity did not recover at ${name}`
    );
  return state;
}

function recorder(probe: Probe, checkpoints: Checkpoint[], expected: Map<string, ExpectedPane>) {
  const {page, actual, destination} = probe;
  return async (name: string, mounted?: PaneState[]) => {
    const state = await checkpointPanes(page, name, actual);
    const picture = `${name}.png`;
    const webgl = state.filter((pane) => pane.backend === 'webgl').length;
    checkpoints.push({name, mounted, panes: state, webgl, picture});
    await page.screenshot({path: path.join(destination, picture)});
    verifyPool(state, {cap, actual, fallback}, name);
    for (const pane of state) {
      const owner = expected.get(pane.uid);
      if (!owner) throw new Error('Unknown pane UID');
      verifyPane(pane, owner);
    }
    return state;
  };
}
type RecordState = ReturnType<typeof recorder>;

async function simulateLoss(page: Page, record: RecordState) {
  const state = await panes(page);
  const target = state.find((pane) => pane.backend === 'webgl' && pane.visible && pane.hasContext);
  if (!target) throw new Error('No live WebGL context available for loss simulation');
  const isBackend = async (backend: string) => {
    const current = await panes(page);
    return current.some((pane) => pane.uid === target.uid && pane.backend === backend);
  };
  await loseContext(page, target.uid);
  await waitForCondition(() => isBackend(fallback), 5000, 'Context loss did not detach WebGL');
  const lost = await record('context-lost');
  const failed = lost.find((pane) => pane.uid === target.uid);
  verifyCooldown(failed, fallback);
  await waitForCondition(() => isBackend('webgl'), 5000, 'Context not reacquired');
  const recovered = await record('reacquired');
  verifyReacquisition(
    failed,
    recovered.find((pane) => pane.uid === target.uid)
  );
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

async function cycleTab(page: Page, record: RecordState, expected: Map<string, ExpectedPane>) {
  await page.keyboard.press('Control+Shift+T');
  const mounted = await addPane(page, expected, 4);
  const hidden = await record('tab-hidden', mounted);
  if (hidden.slice(0, 3).some((pane) => pane.visible || pane.backend === 'webgl'))
    throw new Error('Covered pane retained a slot');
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
  await record('tab-restored');
  await page.keyboard.press('Control+2');
  await page.keyboard.press('Control+Shift+W');
  await waitForPanes(page, 3);
  await settleLayout(page);
}

async function reopen(page: Page, record: RecordState, expected: Map<string, ExpectedPane>) {
  const state = await panes(page);
  const closing = state.find((pane) => pane.active)?.uid;
  if (!closing) throw new Error('Closing pane missing');
  await page.keyboard.press('Control+Shift+W');
  await waitForPanes(page, 2);
  await settleLayout(page);
  const closed = await record('pane-closed');
  assert.ok(!closed.some((pane) => pane.uid === closing), 'Closed pane retained its slot');
  await page.keyboard.press('Control+Shift+D');
  const mounted = await addPane(page, expected, 3);
  await record('pane-reopened', mounted);
}

async function runPool(probe: Probe) {
  const {page, actual, destination, build} = probe;
  const checkpoints: Checkpoint[] = [];
  const expected = new Map<string, ExpectedPane>();
  const record = recorder(probe, checkpoints, expected);
  const report = () => ({
    build,
    actual,
    cap,
    fallback,
    disableGPU,
    rounds,
    shellCommand,
    expected: [...expected.values()],
    checkpoints
  });
  try {
    await pressure(probe, record, expected);
    await cycleTab(page, record, expected);
    await reopen(page, record, expected);
    for (let round = 0; round < rounds; round++) {
      for (let index = 0; index < 3; index++) await focusPane(page, index);
      await record(`cycle-${round}`);
    }
    const [first] = await record('final');
    const owner = expectedPane(first);
    assert.throws(() => verifyPane({...first, records: first.records.slice(1)}, owner), /PTY record/);
    assert.throws(() => verifyPane({...first, selection: ''}, owner), /Lost selection/);
    await writeFile(
      path.join(destination, 'report.json'),
      JSON.stringify({...report(), negativeCaught: true}, null, 2)
    );
    console.log(JSON.stringify({actual, cap, checkpoints: checkpoints.map(({name, webgl}) => ({name, webgl}))}));
  } catch (error) {
    const observed = await panes(page).catch(() => []);
    await page.screenshot({path: path.join(destination, 'failure.png')}).catch(() => {});
    await writeFile(
      path.join(destination, 'failure.json'),
      JSON.stringify({...report(), observed, error: String(error)}, null, 2)
    );
    throw error;
  }
}

await runProbe(options, runPool, poolLaunch(options));
