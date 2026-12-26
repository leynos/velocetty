/** @file Replay cap, eviction, context loss and reacquisition through Electron PTYs. */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {runProbe} from './launch';
import {loseContext, panes, selectRecord, type PaneState} from './pool-probe';

type Checkpoint = {name: string; panes: PaneState[]; webgl: number; picture: string};

function parseRecord(line: string) {
  const match = /^P(\d+)-(\d)$/.exec(line);
  if (!match) throw new Error('Malformed PTY record: ' + line);
  return {owner: match[1], number: match[2]};
}

function isOrderedRecord(record: ReturnType<typeof parseRecord>, index: number, owner: string) {
  return record.owner === owner && record.number === String(index + 1);
}

function registerOwner(owner: string | undefined, owners: Set<string>) {
  if (!owner || owners.has(owner)) throw new Error('PTY ownership is not unique');
  owners.add(owner);
  return owner;
}

function assertPaneRecords(pane: PaneState, owners: Set<string>) {
  if (pane.records.length !== 3) throw new Error('Missing PTY record in ' + pane.uid);
  const records = pane.records.map(parseRecord);
  const owner = registerOwner(records[0]?.owner, owners);
  const isOrdered = records.every((record, index) => isOrderedRecord(record, index, owner));
  if (!isOrdered) throw new Error('PTY records out of order in ' + pane.uid);
}

function assertRecords(states: PaneState[]) {
  const owners = new Set<string>();
  for (const pane of states) assertPaneRecords(pane, owners);
}

function assertCap(states: PaneState[], cap: number) {
  const count = states.filter((pane) => pane.backend === 'webgl').length;
  if (count > cap) throw new Error(`WebGL cap exceeded: ${count} > ${cap}`);
}

async function split(page: Page, expected: number) {
  await page.keyboard.press('Control+Shift+D');
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state.length === expected;
    },
    10_000,
    'Split pane missing'
  );
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state.every((pane) => pane.records.length === 3);
    },
    10_000,
    'Split pane PTY output missing'
  );
}

async function expectPaneCount(page: Page, count: number, message: string) {
  await waitForCondition(
    async () => {
      const state = await panes(page);
      return state.length === count && state.every((pane) => pane.records.length === 3);
    },
    10_000,
    message
  );
}

await runProbe(async ({page, destination, actual}) => {
  const cap = Number(process.argv.find((argument) => argument.startsWith('--cap='))?.slice(6) ?? '2');
  if (cap !== 2) throw new Error('This pinned replay requires cap 2');
  const fallback = process.argv.find((argument) => argument.startsWith('--fallback='))?.slice(11) ?? 'canvas';
  if (!['canvas', 'dom'].includes(fallback)) throw new Error('Expected Canvas or DOM fallback');
  const rounds = process.argv.includes('--stress') ? 6 : 1;
  const checkpoints: Checkpoint[] = [];
  const record = async (name: string) => {
    const state = await panes(page);
    assertCap(state, cap);
    assertRecords(state);
    if (actual !== 'webgl' && state.some((pane) => pane.backend === 'webgl')) {
      throw new Error('Unexpected WebGL renderer in fallback run');
    }
    const picture = name + '.png';
    await page.screenshot({path: path.join(destination, picture)});
    checkpoints.push({name, panes: state, webgl: state.filter((pane) => pane.backend === 'webgl').length, picture});
    return state;
  };
  try {
    await waitForCondition(
      async () => {
        const state = await panes(page);
        return state[0]?.records.length === 3;
      },
      10_000,
      'Initial PTY output missing'
    );
    const initial = await record('cap-minus-one');
    if (actual === 'webgl' && initial[0]?.backend !== 'webgl') throw new Error('Expected one WebGL pane');
    for (const pane of initial) {
      if ((await selectRecord(page, pane.uid)) !== 'P') throw new Error('Selection failed in ' + pane.uid);
    }
    await split(page, 2);
    const atCap = await record('at-cap');
    if (actual === 'webgl' && atCap.filter((pane) => pane.backend === 'webgl').length !== cap) {
      throw new Error('Expected two WebGL panes at capacity');
    }
    await split(page, 3);
    const overCap = await record('over-cap');
    if (actual === 'webgl' && overCap.filter((pane) => pane.backend === 'webgl').length !== cap) {
      throw new Error('Expected saturated WebGL pool');
    }
    if (actual === 'webgl' && overCap[0]?.backend !== fallback) {
      throw new Error('Least recently visible pane did not fall back');
    }
    if (actual === 'webgl')
      await waitForCondition(
        async () => {
          const state = await panes(page);
          return state.some((pane) => pane.backend === 'webgl' && pane.visible && pane.hasContext);
        },
        5000,
        'No live WebGL context available for loss simulation'
      );
    const ready = await panes(page);
    const active = ready.find((pane) => pane.backend === 'webgl' && pane.visible && pane.hasContext);
    if (active) {
      await loseContext(page, active.uid);
      await waitForCondition(
        async () => {
          const state = await panes(page);
          return state.find((pane) => pane.uid === active.uid)?.backend !== 'webgl';
        },
        5000,
        'Context loss did not detach WebGL'
      );
      const lost = await record('context-lost');
      const target = lost.find((pane) => pane.uid === active.uid);
      if (
        target?.backend !== fallback ||
        target.failureCount !== 1 ||
        target.cooldownMs !== 500 ||
        !target.retryPending
      )
        throw new Error('Context-loss cooldown state missing');
      await waitForCondition(
        async () => {
          const state = await panes(page);
          return state.some((pane) => pane.uid === active.uid && pane.backend === 'webgl');
        },
        5000,
        'Context did not become eligible again'
      );
      const reacquired = await record('reacquired');
      if (reacquired.find((pane) => pane.uid === active.uid)?.backend !== 'webgl') {
        throw new Error('Lost pane did not retain its reacquired context');
      }
    }
    await page.keyboard.press('Control+Shift+T');
    await expectPaneCount(page, 4, 'Visibility tab missing');
    const hidden = await record('tab-hidden');
    if (hidden.slice(0, 3).some((pane) => pane.visible || pane.backend === 'webgl')) {
      throw new Error('Covered split pane retained a WebGL slot');
    }
    await page.keyboard.press('Control+1');
    await waitForCondition(
      async () => {
        const state = await panes(page);
        return state.slice(0, 3).every((pane) => pane.visible);
      },
      5000,
      'Split panes did not become visible'
    );
    await record('tab-restored');
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+Shift+W');
    await expectPaneCount(page, 3, 'Visibility tab did not close');
    await page.locator('.term_wrapper').last().click();
    const beforeClose = await panes(page);
    const closing = beforeClose.at(-1)?.uid;
    if (!closing) throw new Error('Closing pane missing');
    await page.keyboard.press('Control+Shift+W');
    await expectPaneCount(page, 2, 'Split pane did not close');
    const closed = await record('pane-closed');
    if (closed.some((pane) => pane.uid === closing)) throw new Error('Closed pane retained its pool slot');
    await split(page, 3);
    const reopened = await record('pane-reopened');
    if (reopened.some((pane) => pane.uid === closing)) throw new Error('Reopened pane reused the closed UID');
    for (let round = 0; round < rounds; round += 1) {
      for (let pane = 0; pane < 3; pane += 1) await page.locator('.term_wrapper').nth(pane).click();
      await record('cycle-' + round);
    }
    const final = await panes(page);
    for (const pane of final) {
      if ((await selectRecord(page, pane.uid)) !== 'P') throw new Error('Selection lost in ' + pane.uid);
    }
    // Negative control: a missing numbered record must be rejected by the same assertion.
    let negativeCaught = false;
    const first = final[0];
    try {
      assertRecords([{...first, records: first.records.slice(1)}]);
    } catch {
      negativeCaught = true;
    }
    if (!negativeCaught) throw new Error('Negative control failed');
    await record('final');
    await writeFile(
      path.join(destination, 'report.json'),
      JSON.stringify({actual, fallback, cap, negativeCaught, checkpoints}, null, 2)
    );
    console.log(JSON.stringify({actual, cap, checkpoints: checkpoints.map(({name, webgl}) => ({name, webgl}))}));
  } catch (error) {
    const observed = await panes(page).catch(() => []);
    await page.screenshot({path: path.join(destination, 'failure.png')}).catch(() => {});
    await writeFile(
      path.join(destination, 'failure.json'),
      JSON.stringify({actual, cap, checkpoints, observed, error: String(error)}, null, 2)
    );
    throw error;
  }
});
