/** @file Replay mixed-width reflow through Electron, both buffers and a silent PTY. */
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {runProbe} from './launch';
import {snapshot} from './probe';
import {
  alternateBytes,
  fixtureDigest,
  initialColumns,
  initialRows,
  primaryBytes,
  returnBytes,
  stressChunks,
  stressCycles
} from './reflow/oracle';
import {compareReflow} from './reflow/compare';
import type {Checkpoint} from './reflow/compare';
import {runNoSentinelControl} from './reflow/no-sentinel';

const shellCommand =
  'stty size >> "$HOME/resize-notifications"; trap \'stty size >> "$HOME/resize-notifications"\' WINCH; while :; do sleep 0.05; done';
const revision = process.argv[6];
if (!['5.3', '5.5', '6.0'].includes(revision)) throw new Error('Specify xterm revision');
const isStress = process.argv.includes('--stress');
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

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
  await page.locator('.xterm').first().click();
  await page.keyboard.press('Control+Shift+D');
  await waitForCondition(
    async () => (await page.locator('hr[aria-label="Resize panes"]').count()) > 0,
    10_000,
    'Splitter did not mount'
  );
  // The headless Linux divider has a zero-height box, while its parent pane
  // has real bounds. Dispatch the same mouse events handled by SplitPane.
  await page.evaluate(() => {
    const divider = document.querySelector('hr[aria-label="Resize panes"]');
    if (!divider) throw new Error('No splitter');
    const box = divider.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y;
    divider.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, clientX: x, clientY: y}));
    globalThis.dispatchEvent(new MouseEvent('mousemove', {bubbles: true, clientX: x + 120, clientY: y}));
    globalThis.dispatchEvent(new MouseEvent('mouseup', {bubbles: true, clientX: x + 120, clientY: y}));
  });
  await waitForCondition(
    () => page.evaluate((rows) => globalThis.__baudProbe.term.rows > rows, initialRows),
    10_000,
    'Splitter did not resize the original PTY'
  );
}

type Sample = Readonly<{
  cycle: number;
  id: Checkpoint;
  state: Awaited<ReturnType<typeof snapshot>>;
  selection: string;
  ptySize: string;
  expectedWrites: number;
  picture: string | null;
  differences: readonly string[];
}>;

await runProbe(async ({page, destination, home, actual}) => {
  if (process.argv.includes('--no-sentinel-control')) {
    await runNoSentinelControl(page, destination, revision, actual);
    return;
  }
  await waitForCondition(() => Bun.file(path.join(home, 'resize-notifications')).exists(), 10_000, 'No PTY size log');
  const samples: Sample[] = [];
  const cycles = isStress ? stressCycles : 1;
  let expectedWrites = 0;
  const record = async (id: Checkpoint, cycle: number) => {
    await settle(page);
    await waitForPtySize(page, home);
    const state = await snapshot(page);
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
    const shouldCapture = !isStress || differences.length > 0;
    const picture = shouldCapture ? path.join(destination, `${String(cycle).padStart(2, '0')}-${id}.png`) : null;
    if (picture) await page.locator('.term_active .xterm-screen').first().screenshot({path: picture});
    samples.push({cycle, id, state: {...state, frames: []}, selection, ptySize, expectedWrites, picture, differences});
    await writeFile(
      path.join(destination, 'report.json'),
      JSON.stringify({status: differences.length > 0 ? 'mismatch' : 'running', samples}, null, 2)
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
  await dragSplitter(page);
  await record('splitter-drag', cycles - 1);
  await writeFile(
    path.join(destination, 'report.json'),
    JSON.stringify({status: 'pass', revision, actual, fixtureDigest: fixtureDigest(), cycles, samples}, null, 2)
  );
  console.log(`${revision} ${actual}: ${cycles} cycles, ${samples.length} checkpoints`);
}, shellCommand);
