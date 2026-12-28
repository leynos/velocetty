/** @file Run the four seeded Notcurses demos in a packaged Linux PTY and save the actual summary. */
import {mkdir, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {installProbe} from '../probe';
import {demoFrames} from './notcurses-summary';

const [destination, binary, build, data] = process.argv.slice(2);
if (!destination || !binary || !build || !data) throw new Error('Supply evidence, executable, demo build and data');

async function summary(page: Page) {
  return page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    const buffer = term.buffer.active;
    return Array.from(
      {length: term.rows},
      (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? ''
    );
  });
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
  try {
    await waitForCondition(
      async () => {
        const lines = await summary(page);
        return lines.includes('BAUD-KMUG-DONE');
      },
      120_000,
      'Missing demo summary'
    );
  } finally {
    const output = await summary(page);
    await writeFile(path.join(destination, 'summary.txt'), output.join('\n'));
    await page.screenshot({path: path.join(destination, 'summary.png')});
  }
  const lines = await summary(page);
  if (!lines.includes('BAUD-KMUG-0')) throw new Error('Notcurses failed');
  await writeFile(path.join(destination, 'frames.json'), JSON.stringify(demoFrames(lines)));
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
    await exercise(await app.firstWindow({timeout: 90_000}));
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
