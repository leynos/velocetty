/**
 * @file Run the packaged four-pane comparison with explicit runtime config.
 * The entry point parses process inputs once, then passes a typed runtime
 * context to the scenario, workload schedule and shell-recovery commands.
 */
import type {Surface} from './captures';
import {parseRunConfig, type FourPaneConfig} from './configuration';
import {workloadCommands} from './continuity';
import {requireRecovery} from './qualification';
import {soak} from './schedule';
import {mkdir, writeFile} from 'node:fs/promises';
import {loadavg} from 'node:os';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {samplePanes, installPaneReaders, capturePaneCrops, captureSelectedGlyphEvidence} from './observe';
import {recoverOnFailure, recoverBeforeReporting, submitRecoveryMarker} from './recovery';
import type {InteractionClock} from './interaction';
import {allPanesReturnedToViewport} from './selected-glyph';
import {sampleEvidence, type SampleEvidence} from './sample-evidence';
import {assessStartup, assertStartup} from './startup-checkpoint';

type Profile = Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>;
type RunContext = Readonly<{
  config: FourPaneConfig;
  profile: Profile;
  evidence: SampleEvidence;
  events: object[];
  startedAt: number;
  clock: InteractionClock;
}>;

const panes = (page: Page) => page.locator('.term_wrapper:visible');

function systemClock(): InteractionClock {
  return {now: () => performance.now(), sleep: (milliseconds) => Bun.sleep(milliseconds)};
}

async function count(page: Page, total: number) {
  await waitForCondition(async () => (await panes(page).count()) === total, 15_000, `Expected ${total} visible panes`);
}

async function press(page: Page, key: string, context: RunContext) {
  await page.keyboard.press(key);
  context.events.push({key, at: context.clock.now() - context.startedAt});
}

async function split(page: Page, key: string, total: number, context: RunContext) {
  await press(page, key, context);
  await count(page, total);
}

async function mark(page: Page, index: number, context: RunContext) {
  const target = panes(page).nth(index);
  await target.click();
  await waitForCondition(
    () => target.evaluate((node) => node.contains(document.activeElement)),
    5000,
    'Pane did not acquire focus'
  );
  // Concatenate at the shell so command echo cannot satisfy the sentinel.
  await page.keyboard.type(`echo PANE-${index}'-OK'`, {delay: 20});
  await press(page, 'Enter', context);
  await waitForCondition(
    async () => {
      const current = await samplePanes(page);
      return current[index]?.lines.includes(`PANE-${index}-OK`) ?? false;
    },
    15_000,
    `Missing sentinel in pane ${index}`
  );
}

async function checkpoint(
  surface: Surface,
  label: string,
  context: RunContext,
  baseline?: readonly {uid: string; generation: number}[]
) {
  const {page} = surface;
  const state = await samplePanes(page);
  if (state.length !== 4) throw new Error('Expected exactly four on-screen PTYs');
  const contexts = await liveContexts(page);
  const images = await capturePaneCrops(surface);
  const markers = state.map((_, index) => `PANE-${index}-OK`);
  const captured = await captureSelectedGlyphEvidence(surface, state, markers);
  const assessment = assessStartup({state, contexts, captured, baseline});
  const hashes = await context.evidence.writeCaptureEvidence(label, images);
  context.events.push({
    label,
    at: context.clock.now() - context.startedAt,
    contexts,
    hashes,
    state,
    glyphs: assessment.glyphs
  });
  assertStartup(assessment);
  return state;
}

async function theme(context: RunContext, alternate: boolean) {
  await context.profile.seedFile({
    configDir: context.profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        disableAutoUpdates: true,
        autoUpdatePlugins: false,
        backgroundColor: alternate ? '#102438' : '#171717',
        fontSize: 14,
        shellArgs: ['--noprofile', '--norc'],
        webGLRenderer: context.config.backend === 'swiftshader',
        webGLRendererMaxContexts: 2
      },
      plugins: [],
      localPlugins: []
    })
  });
}

async function restore(page: Page, context: RunContext) {
  await page.keyboard.press('Control+1');
  // Hidden tabs stay mounted off screen, so :visible alone includes their PTYs.
  await waitForCondition(
    async () => {
      const boxes = await Promise.all([0, 1, 2, 3].map((index) => panes(page).nth(index).boundingBox()));
      return allPanesReturnedToViewport({boxes});
    },
    15_000,
    'Not all original panes returned to the viewport'
  );
  return context.clock.now();
}

async function run(surface: Surface, context: RunContext) {
  const {page} = surface;
  await waitForRendererReady(page, 60_000);
  await page.locator('.xterm').first().click();
  await split(page, 'Control+Shift+D', 2, context);
  await split(page, 'Control+Shift+E', 3, context);
  await panes(page).first().click();
  await split(page, 'Control+Shift+E', 4, context);
  await installPaneReaders(page);
  for (let index = 0; index < workloadCommands.length; index += 1) await mark(page, index, context);
  const initial = await checkpoint(surface, 'initial', context);
  for (const index of [1, 2, 3, 0]) await panes(page).nth(index).click();
  for (const key of ['Control+=', 'Control+0']) await press(page, key, context);
  for (const total of [1, 2, 3]) {
    await press(page, 'Control+Shift+T', context);
    await waitForCondition(async () => (await page.locator('nav ul li').count()) > total, 15_000, 'Missing stress tab');
  }
  const restoreStartedAt = context.clock.now();
  await restore(page, context);
  context.events.push({visibleAfterMs: context.clock.now() - restoreStartedAt});
  await checkpoint(surface, 'restored', context, initial);
}

async function recover(surface: Surface, context: RunContext) {
  const {page} = surface;
  await panes(page).nth(3).click();
  await page.keyboard.press('q');
  for (let index = 0; index < workloadCommands.length; index += 1) {
    await panes(page).nth(index).click();
    await press(page, 'Control+c', context);
    await context.clock.sleep(400);
    await submitRecoveryMarker(
      {
        type: (text, options) => page.keyboard.type(text, options),
        submit: () => press(page, 'Enter', context)
      },
      index
    );
  }
  await context.clock.sleep(1000);
  const state = await samplePanes(page);
  const recovered = state.map((pane, index) => pane.lines.includes(`RETURN-${index}-OK`));
  context.events.push({
    recovered,
    state,
    hashes: await context.evidence.writeCaptureEvidence('recovery', await capturePaneCrops(surface))
  });
  requireRecovery(recovered);
}

/** Example: a zero-second run verifies four PTYs and their return to the shell. */
export async function runConfigured(config: FourPaneConfig, measure = soak) {
  await mkdir(config.folder);
  const profile = await createIsolatedE2EEnvironment();
  const clock = systemClock();
  const context: RunContext = {
    config,
    profile,
    evidence: sampleEvidence(config.folder),
    events: [],
    startedAt: clock.now(),
    clock
  };
  try {
    await theme(context, false);
    const mode = config.backend === 'gpu-off' ? '--disable-gpu' : '--use-angle=swiftshader';
    const app = await _electron.launch({
      executablePath: config.binary,
      args: ['--no-sandbox', '--ozone-platform=x11', mode],
      env: {...profile.env, SHELL: '/bin/bash', RUN_E2E: '1'}
    });
    try {
      const surface = {page: await app.firstWindow(), app};
      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1880, 1400));
      try {
        await run(surface, context);
        if (config.seconds > 0) {
          if (!config.baudDir) throw new Error('Set BAUD_DIR to the reviewed workload directory');
          const result = await recoverOnFailure(
            measure({
              ...surface,
              folder: config.folder,
              seconds: config.seconds,
              baudDir: config.baudDir,
              theme: (alternate) => theme(context, alternate),
              evidence: context.evidence,
              readLoadAverage: loadavg,
              clock: context.clock
            }),
            () => recover(surface, context)
          );
          context.events.push(result);
          await recoverBeforeReporting(result.incompleteSamples, () => recover(surface, context));
        } else {
          await recover(surface, context);
        }
        context.events.push({complete: true});
      } catch (error) {
        context.events.push({failure: await samplePanes(surface.page).catch(() => [])});
        throw error;
      }
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
    await writeFile(
      path.join(config.folder, 'events.json'),
      JSON.stringify({binary: config.binary, backend: config.backend, events: context.events}, null, 2),
      {flag: 'wx'}
    );
  }
}

if (import.meta.main) await runConfigured(parseRunConfig(process.argv.slice(2), process.env));
