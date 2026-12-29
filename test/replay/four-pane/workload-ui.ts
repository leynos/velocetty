/** @file Drive the four shell workloads and scripted window transitions for schedule.ts. */
import type {ElectronApplication, Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import type {Surface} from './captures';
import {workloadCommands} from './continuity';
import type {InteractionClock} from './interaction';
import {samplePanes} from './observe';
import {allPanesReturnedToViewport} from './selected-glyph';
import {inspectRestoredGlyphs, restorePorts} from './restore-evidence';
import type {createRestoreRecorder} from './restore-failure-evidence';

export type WorkloadSurface = Surface & {
  baudDir: string;
  theme: (alternate: boolean) => Promise<void>;
  clock: InteractionClock;
};

const pane = ({page, index}: Readonly<{page: Page; index: number}>) => page.locator('.term_wrapper').nth(index);

/** Example: await launchWorkloads(run) starts the four commands in their assigned panes. */
export async function launchWorkloads({page, baudDir}: WorkloadSurface) {
  for (const i of [0, 2, 3, 1]) {
    const name = workloadCommands[i];
    console.log('Launching', name);
    await pane({page, index: i}).click();
    await page.keyboard.type(`bash "${baudDir}/${name}.sh"`, {delay: 15});
    await page.keyboard.press('Enter');
  }
}

async function drag({page, step}: Readonly<{page: Page; step: number}>) {
  const divider = page.locator('[aria-label="Resize panes"]').first();
  const box = await divider.boundingBox();
  if (!box || box.height * box.width === 0) throw new Error('Missing divider hit area');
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

async function minimize(app: ElectronApplication, clock: InteractionClock) {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].minimize());
  await clock.sleep(300);
  const minimized = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMinimized());
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
  await clock.sleep(300);
  return minimized;
}

async function replaceAuxiliaryPane(page: Page, clock: InteractionClock) {
  const panes = page.locator('.term_wrapper');
  const original = await panes.count();
  for (const [key, total] of [
    ['Control+Shift+D', original + 1],
    ['Control+Shift+W', original]
  ] as const) {
    await page.keyboard.press(key);
    await waitForCondition(async () => (await panes.count()) === total, 10_000, `Auxiliary split failed ${key}`);
    await clock.sleep(500);
  }
}

async function restore(page: Page, clock: InteractionClock) {
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => {
      const box = await pane({page, index: 0}).boundingBox();
      return Boolean(box && box.x < 0);
    },
    10_000,
    'Failed to hide original tab'
  );
  await replaceAuxiliaryPane(page, clock);
  const start = clock.now();
  await page.keyboard.press('Control+1');
  await waitForCondition(
    async () => {
      const boxes = await Promise.all([0, 1, 2, 3].map((index) => pane({page, index}).boundingBox()));
      return allPanesReturnedToViewport({boxes});
    },
    10_000,
    'Not all original pane hosts returned to the viewport'
  );
  return clock.now() - start;
}

/** Example: await exercise(run, 6, retain) probes the second scheduled restore. */
export async function exercise(run: WorkloadSurface, sample: number, retain: ReturnType<typeof createRestoreRecorder>) {
  const step = sample / 6;
  const {page, app, theme} = run;
  const before = await samplePanes(page);
  await pane({page, index: step % 4}).click();
  const divider = await drag({page, step});
  await page.keyboard.press(step % 2 === 0 ? 'Control+=' : 'Control+0');
  await theme(step % 2 === 0);
  const minimized = await minimize(app, run.clock);
  const paneReturnToViewportMs = await restore(page, run.clock);
  const state = {step: sample, before, after: await samplePanes(page)};
  const report = await inspectRestoredGlyphs(state, restorePorts(run));
  if (report.failure !== null) {
    await retain({step: sample, before, attempts: report.attempts, failure: report.failure, selected: report.evidence});
  }
  return {
    divider,
    minimized,
    paneReturnToViewportMs,
    focus: step % 4,
    zoom: step % 2 === 0 ? 'in' : 'reset',
    requestedTheme: step % 2 === 0 ? '#102438' : '#171717',
    restoreGlyphs: report.evidence,
    superseded: report.superseded,
    restoreGlyphFailure: report.failure,
    before: before.map(({webgl, canvas, dom, dpr, background, fontSize}) => ({
      webgl,
      canvas,
      dom,
      dpr,
      background,
      fontSize
    }))
  };
}
