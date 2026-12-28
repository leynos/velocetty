/** @file Bounded packaged Linux control for the four-pane comparison. Run with a disposable Bash profile. */
import type {Surface} from './captures';
import {requirePanes, requireRecovery} from './qualification';
import {soak} from './schedule';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {samplePanes, captureEvidence} from './observe';
import {recoverBeforeReporting, submitRecoveryMarker} from './recovery';

const [binary, folder, backend] = process.argv.slice(2);
if (!binary || !folder || !['gpu-off', 'swiftshader'].includes(backend))
  throw new Error('Pass executable, new evidence folder and gpu-off or swiftshader');
await mkdir(folder);
const profile = await createIsolatedE2EEnvironment();
const mode = backend === 'gpu-off' ? '--disable-gpu' : '--use-angle=swiftshader';
const started = performance.now();
const events: object[] = [];
const panes = (page: Page) => page.locator('.term_wrapper:visible');
async function count(page: Page, total: number) {
  await waitForCondition(async () => (await panes(page).count()) === total, 15_000, `Expected ${total} visible panes`);
}
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  events.push({key, at: performance.now() - started});
}
async function split(page: Page, key: string, total: number) {
  await press(page, key);
  await count(page, total);
}
async function mark(page: Page, index: number) {
  const target = panes(page).nth(index);
  await target.click();
  await waitForCondition(
    () => target.evaluate((node) => node.contains(document.activeElement)),
    5000,
    'Pane did not acquire focus'
  );
  // Concatenate at the shell so command echo cannot satisfy the sentinel.
  await page.keyboard.type(`echo PANE-${index}'-OK'`, {delay: 20});
  await press(page, 'Enter');
  await waitForCondition(
    async () => {
      const current = await samplePanes(page);
      return current[index]?.lines.includes(`PANE-${index}-OK`) ?? false;
    },
    15_000,
    `Missing sentinel in pane ${index}`
  );
}
async function checkpoint({page, app}: Surface, label: string) {
  const state = await samplePanes(page);
  if (state.length !== 4) throw new Error('Expected exactly four on-screen PTYs');
  const contexts = await liveContexts(page);
  const hashes = await captureEvidence({page, app}, folder, label);
  events.push({label, at: performance.now() - started, contexts, hashes, state});
  requirePanes(state, contexts);
  for (const [index, pane] of state.entries()) {
    if (!pane.lines.includes(`PANE-${index}-OK`)) throw new Error(`Lost sentinel: ${index}`);
  }
}
async function run({page, app}: Surface) {
  await waitForRendererReady(page, 60_000);
  await page.locator('.xterm').first().click();
  await split(page, 'Control+Shift+D', 2);
  await split(page, 'Control+Shift+E', 3);
  await panes(page).first().click();
  await split(page, 'Control+Shift+E', 4);
  for (const index of [0, 1, 2, 3]) await mark(page, index);
  await checkpoint({page, app}, 'initial');
  for (const index of [1, 2, 3, 0]) await panes(page).nth(index).click();
  for (const key of ['Control+=', 'Control+0']) await press(page, key);
  for (const total of [1, 2, 3]) {
    await press(page, 'Control+Shift+T');
    await waitForCondition(async () => (await page.locator('nav ul li').count()) > total, 15_000, 'Missing stress tab');
  }
  const restore = performance.now();
  await press(page, 'Control+1');
  // Hidden tabs stay mounted off screen, so :visible alone includes their PTYs.
  await waitForCondition(
    async () => {
      const rect = await panes(page).first().boundingBox();
      return rect !== null && rect.x >= 0;
    },
    15_000,
    'Original pane did not return to the viewport'
  );
  events.push({visibleAfterMs: performance.now() - restore});
  await checkpoint({page, app}, 'restored');
}
async function recover({page, app}: Surface) {
  await panes(page).nth(3).click();
  await page.keyboard.press('q');
  for (const index of [0, 1, 2, 3]) {
    await panes(page).nth(index).click();
    await press(page, 'Control+c');
    await Bun.sleep(400);
    await submitRecoveryMarker(
      {
        type: (text, options) => page.keyboard.type(text, options),
        submit: () => press(page, 'Enter')
      },
      index
    );
  }
  await Bun.sleep(1000);
  const state = await samplePanes(page);
  const recovered = state.map((pane, index) => pane.lines.includes(`RETURN-${index}-OK`));
  events.push({recovered, state, hashes: await captureEvidence({page, app}, folder, 'recovery')});
  requireRecovery(recovered);
}

async function theme(alternate: boolean) {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        disableAutoUpdates: true,
        autoUpdatePlugins: false,
        backgroundColor: alternate ? '#102438' : '#171717',
        fontSize: 10,
        shellArgs: ['--noprofile', '--norc'],
        webGLRenderer: backend === 'swiftshader',
        webGLRendererMaxContexts: 2
      },
      plugins: [],
      localPlugins: []
    })
  });
}
const seconds = Number(process.argv[5] ?? 0);
try {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 1800) throw new Error('Expected 0–1800 seconds');
  if (seconds && !process.env.BAUD_DIR) throw new Error('Set BAUD_DIR to the reviewed workload directory');
  await theme(false);
  const app = await _electron.launch({
    executablePath: binary,
    args: ['--no-sandbox', '--ozone-platform=x11', mode],
    env: {...profile.env, SHELL: '/bin/bash', RUN_E2E: '1'}
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1640, 1220));
    try {
      await run({page, app});
      if (seconds) {
        const result = await soak({page, app, folder, seconds, theme});
        events.push(result);
        await recoverBeforeReporting(result.incompleteSamples, () => recover({page, app}));
      }
    } catch (error) {
      events.push({failure: await samplePanes(page).catch(() => [])});
      throw error;
    }
    events.push({complete: true});
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
  await writeFile(path.join(folder, 'events.json'), JSON.stringify({binary, backend, events}, null, 2), {flag: 'wx'});
}
