/**
 * @file Check cursor, selection and full scrollback through three WebGL losses and retries.
 * exerciseLoss primes the pane, forces real context loss and saves fallback-N.png,
 * recovery-N.png and loss.json. Each crop is checked against its own renderer
 * in an isolated reference profile before accepting the transition.
 * cli.ts and test/unit/replay-startup.test.ts import exerciseLoss. liveContexts
 * in ./contexts counts live owners. waitForCondition in ../e2e/terminal-restore-probe
 * bounds recovery. loss-verdict.ts checks identities, pictures and state.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {liveContexts} from './contexts';
import {setup} from './replay-profile';
import {sampleProbe} from './probe-queries';
import {paint, picture} from './presentation';
import {fingerprint} from './compare';
import {digest} from './digest';
import {
  requireLossState,
  requireLossFrame,
  requireStableReference,
  type LossRenderer,
  type LossFrame
} from './loss-verdict';

// Fit can choose different column counts for DOM and WebGL on the same
// display. Keep the complete grid inside both renderers' visible regions.
async function prepareGrid(page: Page) {
  await page.evaluate(async () => {
    const {term} = globalThis.__baudProbe;
    term.resize(24, 10);
    await new Promise<void>((done) => term.write('\x1B[?25l', done));
  });
}

async function prime(page: Page, iteration: number) {
  await page.evaluate(async (cycle) => {
    const {term} = globalThis.__baudProbe;
    term.clearSelection();
    // Preserve the original scrollback across all cycles. A new caption
    // makes an otherwise identical replay of an earlier frame detectable.
    const rows = cycle === 0 ? Array.from({length: 100}, (_, i) => `row-${i}`).join('\r\n') : '';
    const lines = `${rows}\r\ncycle-${cycle}\r\nKEEP`;
    // Hide the blinking cursor, but keep its exact buffer position in the oracle.
    const text = `\x1B[?25l${lines}`;
    await new Promise<void>((done) => term.write(text, done));
    const {baseY, cursorY} = term.buffer.active;
    term.select(0, baseY + cursorY, 4);
  }, iteration);
}

async function identity(page: Page) {
  const [contexts, domRows] = await Promise.all([liveContexts(page), page.locator('.xterm-rows').count()]);
  return {contexts, domRows};
}

async function capture(page: Page, destination: string, name: string): Promise<LossFrame> {
  await paint(page);
  const start = await identity(page);
  // Recovery can begin after 500 ms. Keep disk I/O outside the identity checks
  // and sample the stable grid while Chromium captures the same frame.
  const sampleHandle = await page.evaluateHandle(sampleProbe, null);
  try {
    const [image, state] = await Promise.all([
      picture(page),
      page.evaluate(() => {
        const {term} = globalThis.__baudProbe;
        const {baseY, cursorX, cursorY, viewportY} = term.buffer.active;
        return {baseY, cursorX, cursorY, viewportY, selection: term.getSelection(), range: term.getSelectionPosition()};
      })
    ]);
    const end = await identity(page);
    // Transfer the large scrollback only after checking both sides of the frame.
    const sample = await sampleHandle.jsonValue();
    await writeFile(path.join(destination, `${name}.png`), image);
    const frame = {name, start, end, ...fingerprint(sample, digest(image)), ...state};
    await writeFile(
      path.join(destination, `${name}.json`),
      JSON.stringify({frame, lines: sample.lines, columns: sample.columns, rows: sample.rows, buffer: sample.buffer})
    );
    return frame;
  } finally {
    await sampleHandle.dispose();
  }
}

async function lose(page: Page) {
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    // SAFETY: Inspect the live add-on without allocating a replacement context.
    const view = term as typeof term & {
      _addonManager: {_addons: {instance: {_renderer?: {_gl?: WebGL2RenderingContext}}}[]};
    };
    const gl = view._addonManager._addons
      .map(({instance}) => instance._renderer?._gl)
      .find((context) => context instanceof WebGL2RenderingContext);
    const extension = gl?.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('Missing WebGL context-loss extension');
    extension.loseContext();
  });
}

async function waitForWebGL(page: Page) {
  await waitForCondition(async () => (await liveContexts(page)) === 1, 20_000, 'Expected one live WebGL context');
}

async function referenceFrames(page: Page, destination: string, renderer: LossRenderer) {
  if (renderer === 'webgl') await waitForWebGL(page);
  await prepareGrid(page);
  const blank = await capture(page, destination, `${renderer}-blank`);
  const prior = [blank.picture];
  const frames: LossFrame[] = [];
  for (let iteration = 0; iteration < 3; iteration++) {
    await prime(page, iteration);
    const label = `${renderer}-reference-${iteration}`;
    const first = await capture(page, destination, label);
    const second = await capture(page, destination, `${label}-repeat`);
    requireStableReference({first, second, renderer, prior});
    prior.push(first.picture);
    frames.push(first);
  }
  return frames;
}

async function calibrate(destination: string, renderer: LossRenderer) {
  // Import the CLI composition only for the live pass. Each reference gets
  // its own renderer, profile and writer, independent of the loss sequence.
  const {replayOptions} = await import('./cli');
  const {launch, ports} = replayOptions([destination, 'trace', renderer]);
  const {app, profile} = await setup(launch, ports.launch);
  try {
    const page = await app.firstWindow();
    const uninstall = await ports.commands.prepare(page, profile.tempHome, null, ports.pty);
    try {
      return await referenceFrames(page, destination, renderer);
    } finally {
      await uninstall();
    }
  } finally {
    await app.close().finally(() => profile.cleanup());
  }
}

/** Example: exerciseLoss(page, output) saves three checked fallback and recovery pairs. */
export async function exerciseLoss(page: Page, destination: string) {
  const dom = await calibrate(destination, 'dom');
  const webgl = await calibrate(destination, 'webgl');
  await page.bringToFront();
  await waitForWebGL(page);
  await prepareGrid(page);
  const records = [];
  for (let iteration = 0; iteration < 3; iteration += 1) {
    await prime(page, iteration);
    const before = await capture(page, destination, `before-${iteration}`);
    requireLossFrame(before, webgl[iteration], 'webgl');
    await lose(page);
    // Locator.waitFor backs off past the 500 ms recovery window. Poll at
    // the replay driver's fixed cadence without delaying recovery itself.
    await waitForCondition(
      async () => (await page.locator('.xterm-rows').count()) === 1,
      10_000,
      'Expected DOM fallback'
    );
    const during = await capture(page, destination, `fallback-${iteration}`);
    requireLossFrame(during, dom[iteration], 'dom');
    requireLossState(during, before);
    await waitForWebGL(page);
    const after = await capture(page, destination, `recovery-${iteration}`);
    requireLossFrame(after, webgl[iteration], 'webgl');
    requireLossState(after, before);
    records.push({before, during, after});
    await writeFile(path.join(destination, 'loss.json'), JSON.stringify(records));
  }
}
