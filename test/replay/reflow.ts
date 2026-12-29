/** @file Replay mixed-width reflow through Electron, both buffers and a silent PTY. */
import {digest} from './digest';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {filmstripLaunch, parseProbeArguments, runProbe, type Probe} from './launch';
import {detectRenderer} from './filmstrip-queries';
import {waitForFit} from './pty-fit';
import {boundFit} from './reflow/fit';
import {defaultPtyTimeouts} from './pty-options';
import {snapshot} from './probe';
import {
  alternateBytes,
  fixtureDigest,
  initialColumns,
  initialRows,
  primaryBytes,
  returnBytes,
  stressChunks
} from './reflow/oracle';
import {compareReflow} from './reflow/compare';
import type {Checkpoint} from './reflow/compare';
import {runNoSentinelControl} from './reflow/no-sentinel';

// Only the original PTY owns the log. A second shell must never satisfy its resize checks.
const shellCommand = `
log="$HOME/resize-notifications"
(set -C; : > "$log") 2>/dev/null || exec sleep 900
trap 'stty size >> "$log"' WINCH
stty size >> "$log"
while :; do sleep 0.05; done
`;
const args = process.argv.slice(2);
const control = args.length === 6 && args[5] === '--no-sentinel-control';
const options = parseProbeArguments(control ? args.slice(0, 5) : args);
const isStress = options.rounds > 1;
// Both split panes must render simultaneously. Pool eviction is a different workload.
const webGLRendererMaxContexts = options.renderer === 'webgl' ? 2 : 1;
const originalPane = '[data-e2e-restore-terminal="original"]';

async function writeBytes(page: Page, bytes: Uint8Array, cycle: number) {
  const chunks = cycle < 0 ? [bytes] : stressChunks(bytes, cycle);
  const delivered = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  if (digest(delivered) !== digest(bytes)) throw new Error('Chunk schedule changed the input');
  for (const chunk of chunks) {
    await page.evaluate(
      (data) =>
        new Promise<void>((resolve) => {
          globalThis.__baudProbe.term.write(new Uint8Array(data), resolve);
        }),
      [...chunk]
    );
  }
  return chunks.length;
}

async function settle(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

async function lastPtySize(home: string): Promise<string> {
  const log = await readFile(path.join(home, 'resize-notifications'), 'utf8');
  return log.trim().split('\n').at(-1) ?? '';
}

async function waitForPtySize(page: Page, home: string) {
  await waitForCondition(
    async () => {
      const state = await snapshot(page);
      return (await lastPtySize(home)) === `${state.rows} ${state.columns}`;
    },
    10_000,
    'PTY size notification did not match the settled terminal'
  );
}

async function dragSplitter(page: Page) {
  await page.locator(originalPane).click();
  await page.keyboard.press('Control+Shift+D');
  await waitForCondition(
    async () => (await page.locator('hr[aria-label="Resize panes"]').count()) > 0,
    10_000,
    'Splitter did not mount'
  );
  await boundFit('before drag', () => waitForFit(page, defaultPtyTimeouts.fitDebounceMs));
  const before = await snapshot(page);
  // The headless Linux divider has a zero-height box, while its parent pane
  // has real bounds. Dispatch the same mouse events handled by SplitPane.
  await page.evaluate(() => {
    const divider = document.querySelector('hr[aria-label="Resize panes"]');
    if (!divider) throw new Error('No splitter');
    const box = divider.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y;
    const horizontal = divider.getAttribute('aria-orientation') === 'horizontal';
    const target = {bubbles: true, clientX: horizontal ? x : x + 80, clientY: horizontal ? y + 80 : y};
    divider.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, clientX: x, clientY: y}));
    globalThis.dispatchEvent(new MouseEvent('mousemove', target));
    globalThis.dispatchEvent(new MouseEvent('mouseup', target));
  });
  await waitForCondition(
    async () => {
      const after = await snapshot(page);
      return before.rows !== after.rows || before.columns !== after.columns;
    },
    10_000,
    'Splitter did not resize the original PTY'
  );
  await page.locator(originalPane).click();
  await boundFit('after refocus', () => waitForFit(page, defaultPtyTimeouts.fitDebounceMs));
  return {columns: before.columns, rows: before.rows};
}

type Sample = Readonly<{
  cycle: number;
  renderer: Probe['actual'];
  id: Checkpoint;
  state: Awaited<ReturnType<typeof snapshot>>;
  selection: string;
  ptySize: string;
  expectedWrites: number;
  picture: string | null;
  differences: readonly string[];
}>;

async function runReflow(probe: Probe) {
  const {page, destination, home, actual, revision, build, rounds: cycles} = probe;
  if (control) {
    await runNoSentinelControl(probe);
    return;
  }
  await waitForCondition(() => Bun.file(path.join(home, 'resize-notifications')).exists(), 10_000, 'No PTY size log');
  const samples: Sample[] = [];
  const notifications = () => readFile(path.join(home, 'resize-notifications'), 'utf8');
  const identity = {revision, actual, build, cycles, webGLRendererMaxContexts, fixtureDigest: fixtureDigest()};
  await writeFile(path.join(destination, 'reflow.ansi'), Buffer.concat([primaryBytes, alternateBytes, returnBytes]));
  let expectedWrites = 0;
  const record = async (id: Checkpoint, cycle: number) => {
    await settle(page);
    await waitForPtySize(page, home);
    const state = await snapshot(page);
    const renderer = await detectRenderer(page);
    const selection = await page.evaluate(() => globalThis.__baudProbe.term.getSelection());
    const ptySize = await lastPtySize(home);
    const frame = {
      ...state,
      cursor: [state.cursor[0] ?? -1, state.cursor[1] ?? -1] as const,
      selection,
      writeCount: state.writes.length,
      lastPtySize: ptySize
    };
    const differences = compareReflow(id, frame, expectedWrites);
    if (actual !== renderer) differences.push(`Renderer changed from ${actual} to ${renderer}`);
    const shouldCapture = !isStress || differences.length > 0;
    const picture = shouldCapture ? path.join(destination, `${String(cycle).padStart(2, '0')}-${id}.png`) : null;
    if (picture) await page.locator(`${originalPane} .xterm-screen`).screenshot({path: picture});
    samples.push({
      cycle,
      renderer,
      id,
      state: {...state, frames: []},
      selection,
      ptySize,
      expectedWrites,
      picture,
      differences
    });
    await writeFile(
      path.join(destination, 'report.json'),
      JSON.stringify({
        ...identity,
        status: differences.length > 0 ? 'mismatch' : 'running',
        notifications: await notifications(),
        samples
      })
    );
    if (differences.length > 0) throw new Error(`${id}: ${differences.join('; ')}`);
  };
  const resize = async (id: Checkpoint, columns: number, cycle: number) => {
    await page.evaluate(({columns: next, rows}) => globalThis.__baudProbe.term.resize(next, rows), {
      columns,
      rows: initialRows
    });
    await record(id, cycle);
  };
  for (let cycle = 0; cycle < cycles; cycle++) {
    await page.evaluate(
      ({columns, rows}) => {
        const {term, writes} = globalThis.__baudProbe;
        term.resize(columns, rows);
        term.reset();
        writes.length = 0;
      },
      {columns: initialColumns, rows: initialRows}
    );
    expectedWrites = await writeBytes(page, primaryBytes, isStress ? cycle : -1);
    await page.evaluate(() => globalThis.__baudProbe.term.select(0, 0, 3));
    await record('primary-original', cycle);
    await resize('primary-narrow', 9, cycle);
    await resize('primary-wide', 16, cycle);
    await resize('primary-restored', 12, cycle);
    expectedWrites += await writeBytes(page, alternateBytes, isStress ? cycle : -1);
    await record('alternate-original', cycle);
    await resize('alternate-narrow', 9, cycle);
    await resize('alternate-wide', 16, cycle);
    await resize('alternate-restored', 12, cycle);
    expectedWrites += await writeBytes(page, returnBytes, isStress ? cycle : -1);
    await record('primary-returned', cycle);
  }
  const beforeDrag = await dragSplitter(page).catch(async (error: unknown) => {
    const failure = {status: 'splitter-failed', error: String(error), notifications: await notifications()};
    await writeFile(path.join(destination, 'report.json'), JSON.stringify({...identity, ...failure, samples}));
    await page.screenshot({path: path.join(destination, 'splitter-failed.png'), timeout: 3000}).catch(() => null);
    throw error;
  });
  await record('splitter-drag', cycles - 1);
  await writeFile(
    path.join(destination, 'report.json'),
    JSON.stringify({status: 'pass', ...identity, beforeDrag, notifications: await notifications(), samples})
  );
  console.log(`${revision} ${actual}: ${cycles} cycles, ${samples.length} checkpoints`);
}

await runProbe(options, runReflow, {
  ...filmstripLaunch,
  seedProfile: (profile, renderer) =>
    filmstripLaunch.seedProfile(profile, renderer, {shellCommand, webGLRendererMaxContexts})
});
