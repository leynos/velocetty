/** @file Run the packaged four-workload schedule with observable, bounded checkpoints. */
import {appendFile} from 'node:fs/promises';
import {loadavg} from 'node:os';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {samplePanes, pictures} from './observe';
import {distribution, drain, instrument} from './telemetry';

type Run = {
  page: Page;
  app: ElectronApplication;
  folder: string;
  seconds: number;
  theme: (alternate: boolean) => Promise<void>;
};

const pane = (page: Page, index: number) => page.locator('.term_wrapper').nth(index);

async function launchWorkloads(page: Page) {
  const names = ['recap', 'notcurses', 'chafa', 'dashboard'];
  for (const i of [0, 2, 3, 1]) {
    const name = names[i];
    console.log('Launching', name);
    await pane(page, i).click();
    await page.keyboard.type('bash "$BAUD_DIR/' + name + '.sh"', {delay: 15});
    await page.keyboard.press('Enter');
  }
}

async function drag(page: Page, step: number) {
  const divider = page.locator('[aria-label="Resize panes"]').first();
  const box = await divider.boundingBox();
  if (!box || box.height * box.width === 0) return 'no hit area';
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const delta = step % 2 === 0 ? 18 : -18;
  const before = await divider.getAttribute('aria-valuenow');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (box.width < box.height ? delta : 0), y + (box.width < box.height ? 0 : delta), {steps: 4});
  await page.mouse.up();
  return {before, after: await divider.getAttribute('aria-valuenow')};
}

async function minimize(app: ElectronApplication) {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].minimize());
  await Bun.sleep(300);
  const minimized = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMinimized());
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
  await Bun.sleep(300);
  return minimized;
}

async function replaceAuxiliaryPane(page: Page) {
  const panes = page.locator('.term_wrapper');
  const original = await panes.count();
  for (const [key, total] of [
    ['Control+Shift+D', original + 1],
    ['Control+Shift+W', original]
  ] as const) {
    await page.keyboard.press(key);
    await waitForCondition(async () => (await panes.count()) === total, 10_000, 'Auxiliary split failed ' + key);
    await Bun.sleep(500);
  }
}

async function restore(page: Page) {
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => {
      const box = await pane(page, 0).boundingBox();
      return Boolean(box && box.x < 0);
    },
    10_000,
    'Failed to hide original tab'
  );
  await replaceAuxiliaryPane(page);
  const start = performance.now();
  await page.keyboard.press('Control+1');
  await waitForCondition(
    async () => {
      const box = await pane(page, 0).boundingBox();
      return Boolean(box && box.x >= 0);
    },
    10_000,
    'Failed to restore original tab'
  );
  return performance.now() - start;
}

async function measure({app, page}: Run) {
  const memory = await app.evaluate(({app: main}) => ({
    workingSetKiB: main.getAppMetrics().map((item) => item.memory.workingSetSize),
    mainHeap: process.memoryUsage().heapUsed
  }));
  const state = await samplePanes(page);
  const contexts = await liveContexts(page);
  return {memory, load: loadavg(), contexts, state, metrics: await drain(page)};
}

async function exercise(run: Run, step: number) {
  const {page, app, theme} = run;
  await pane(page, step % 4).click();
  const divider = await drag(page, step);
  await page.keyboard.press(step % 2 === 0 ? 'Control+=' : 'Control+0');
  await theme(step % 2 === 0);
  const minimized = await minimize(app);
  const restored = await restore(page);
  return {divider, minimized, restored};
}

async function interact(page: Page, step: number) {
  await pane(page, 3).click();
  const begin = performance.now();
  await page.keyboard.press(String(1 + (step % 3)));
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
  return performance.now() - begin;
}

/** Example: pass seconds=1800 after the startup checks for a reference run. */
export async function soak(run: Run) {
  const {page, folder, seconds} = run;
  await instrument(page);
  await launchWorkloads(page);
  const start = performance.now();
  const timings: number[] = [];
  const restores: number[] = [];
  for (let step = 0; performance.now() - start < seconds * 1000; step++) {
    console.log('Sampling', step);
    const elapsed = performance.now() - start;
    const transition = step % 6 === 0 ? await exercise(run, step / 6) : null;
    if (transition) restores.push(transition.restored);
    const input = await interact(page, step);
    timings.push(input);
    const sample = await measure(run);
    const hashes = step % 6 === 0 ? await pictures(page, folder, 'sample-' + step) : [];
    const record = {step, elapsed, input, transition, hashes, ...sample};
    await appendFile(path.join(folder, 'samples.jsonl'), JSON.stringify(record) + '\n');
    if (sample.contexts > 2 || sample.state.length !== 4) throw new Error('Unexpected pane or context count');
    const next = Math.min((step + 1) * 10_000, seconds * 1000);
    await Bun.sleep(Math.max(0, start + next - performance.now()));
  }
  const duration = performance.now() - start;
  const final = await measure(run);
  await pictures(page, folder, 'final');
  return {
    duration,
    inputToTwoFrames: distribution(timings),
    restores: distribution(restores),
    final
  };
}
