/**
 * @file Run the four seeded Notcurses demos in a packaged Linux PTY.
 * Save the sampled screens and the summary checked by notcurses-summary.ts.
 */
import {mkdir, symlink, writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {installProbe} from '../probe';
import {
  appendDistinctFrame,
  notcursesSampleIntervalMs,
  validateCapture,
  type NotcursesCapture
} from './notcurses-capture';
import {demoFrames} from './notcurses-summary';

const [destination, binary, build, data] = process.argv.slice(2);
if (!destination || !binary || !build || !data) throw new Error('Supply evidence, executable, demo build and data');

async function visibleRows(page: Page) {
  return page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    const buffer = term.buffer.active;
    return Array.from(
      {length: term.rows},
      (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? ''
    );
  });
}

async function captureSequence(page: Page): Promise<NotcursesCapture> {
  const startedAt = performance.now();
  const frames: NotcursesCapture['frames'] = [];
  while (performance.now() - startedAt <= 120_000) {
    const rows = await visibleRows(page);
    appendDistinctFrame(frames, {elapsedMs: Math.round(performance.now() - startedAt), rows});
    if (rows.some((line) => line.includes('BAUD-KMUG-DONE'))) break;
    await page.waitForTimeout(notcursesSampleIntervalMs);
  }
  const capture: NotcursesCapture = {selection: 'kmug', sampleIntervalMs: notcursesSampleIntervalMs, frames};
  return capture;
}

async function exercise(page: Page) {
  await waitForRendererReady(page, 60_000);
  await installProbe(page);
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    const resize = term.resize.bind(term);
    term.resize = () => resize(100, 45);
    resize(100, 45);
  });
  await page.waitForTimeout(1000);
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText('bash "$HOME/run-demo"');
  await page.keyboard.press('Enter');
  const capture = await captureSequence(page);
  validateCapture(capture);
  const output = capture.frames.at(-1)?.rows;
  if (!output) throw new Error('Notcurses capture did not retain a final screen');
  if (!output.includes('BAUD-KMUG-0')) throw new Error('Notcurses failed');
  return {capture, summary: output.join('\n'), frames: demoFrames(output)};
}

await mkdir(destination);
const profile = await createIsolatedE2EEnvironment();
try {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc'], fontSize: 10, webGLRenderer: false},
      plugins: [],
      localPlugins: []
    })
  });
  await symlink(path.resolve(build), path.join(profile.tempHome, 'demo'));
  await symlink(path.resolve(data), path.join(profile.tempHome, 'data'));
  await writeFile(
    path.join(profile.tempHome, 'run-demo'),
    [
      'export TERM=xterm-256color LD_LIBRARY_PATH="$HOME/demo"',
      'test "$(stty size)" = "45 100" && "$HOME/demo/notcurses-demo" -k -c -d 0.1 -p "$HOME/data" kmug',
      String.raw`printf "\nBAUD-KMUG-%s\nBAUD-KMUG-DONE\n" "$?"`
    ].join('\n')
  );
  const app = await _electron.launch({
    executablePath: path.resolve(binary),
    args: ['--no-sandbox', '--use-angle=swiftshader'],
    env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'}
  });
  try {
    const page = await app.firstWindow({timeout: 90_000});
    const {capture, summary, frames} = await exercise(page);
    await writeFile(path.join(destination, 'capture.json'), JSON.stringify(capture));
    await writeFile(path.join(destination, 'summary.txt'), summary);
    await page.screenshot({path: path.join(destination, 'summary.png')});
    await writeFile(path.join(destination, 'frames.json'), JSON.stringify(frames));
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
