/** @file Run width and cursor probes inside a built Electron checkout. */
import {verifyCursor} from './width-policy';
import {installProbe} from './probe';
import {copyFile, mkdir, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../e2e/terminal-restore-probe';

const [destination, entry, binary, revision] = process.argv.slice(2);
if (!destination || !entry || !binary || !revision)
  throw new Error('Supply evidence directory, built entry matching Electron executable and revision');
await mkdir(destination);
const profile = await createIsolatedE2EEnvironment();
const home = (file: string) => path.join(profile.tempHome, file);
await profile.seedFile({
  configDir: profile.velocettyConfigDir,
  fileName: 'config.json5',
  contents: JSON.stringify({
    config: {
      shell: '/bin/bash',
      shellArgs: ['--noprofile', '--norc'],
      fontFamily: 'DejaVu Sans Mono',
      fontSize: 14,
      webGLRenderer: false
    },
    plugins: [],
    localPlugins: []
  })
});
await symlink(path.resolve('target/width/bin/ucs-detect'), home('detect'));
await copyFile('test/replay/cursor.py', home('cursor.py'));
await writeFile(
  home('measure'),
  [
    'set -eu',
    'cd "$HOME"',
    'python3 cursor.py 2>cursor-error || { touch done; exit 1; }',
    './detect --stream stdout --no-terminal-test --no-languages-test --limit-codepoints 12 --limit-category-time 15 --timeout-query 0.5 --save-json widths.json || echo "$?" > status',
    'touch done'
  ].join('\n')
);
const app = await _electron.launch({
  executablePath: path.resolve(binary),
  args: ['--no-sandbox', '--use-angle=swiftshader', path.resolve(entry)],
  env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'}
});
try {
  const page = await app.firstWindow({timeout: 90_000});
  await waitForRendererReady(page, 45_000);
  await installProbe(page);
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    const resize = term.resize.bind(term);
    resize(80, 24);
    term.resize = () => resize(80, 24);
  });
  await page.waitForTimeout(1000);
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText('bash "$HOME/measure"');
  await page.keyboard.press('Enter');
  await waitForCondition(() => Bun.file(home('done')).exists(), 180_000, 'Width probe failed');
} finally {
  for (const file of ['widths.json', 'cursor.json', 'diagnostics', 'status', 'cursor-error']) {
    if (await Bun.file(home(file)).exists()) await copyFile(home(file), path.join(destination, file));
  }
  await app.close();
  await profile.cleanup();
}
const report = await Bun.file(path.join(destination, 'widths.json')).json();
if (!report.test_results || report.error || report.width !== 80 || report.height !== 24)
  throw new Error('Incomplete width probe');
verifyCursor(revision, await Bun.file(path.join(destination, 'cursor.json')).json());
