/**
 * @file Follow Preferences edits through the file to a new PTY process.
 * Node runs this probe because Bun stalls attaching Playwright to Electron
 * on Windows. The Bun build resolves shared TypeScript imports for Node.
 */
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import JSON5 from 'json5';
import {_electron, type Page} from 'playwright';
import {expect} from 'playwright/test';

import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const newTab = process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T';

// A real executable records its argv so quoting or an inherited tail cannot
// pass the test just because the Preferences text happens to look correct.
const probe = `
import {existsSync, writeFileSync} from 'node:fs';
const [filename, ...args] = process.argv.slice(2);
writeFileSync(filename, JSON.stringify(args));
// Bound the lifetime even when the test runner itself is interrupted.
const timer = setInterval(() => {
  if (existsSync(filename + '.done')) clearInterval(timer);
}, 100);
setTimeout(() => clearInterval(timer), 60_000).unref();
`;

async function readArguments(file: string) {
  return JSON5.parse(await readFile(file, 'utf8')).config.shellArgs;
}

async function editArguments(page: Page, config: string, initial: string[], replacement: string[]) {
  await page.keyboard.press(`${modifier}+,`);
  const field = page.locator('#core-shellArgs-control');
  await expect(field).toHaveValue(JSON.stringify(initial), {timeout: 10_000});
  await field.fill('["bash", 1]');
  await field.press('Enter');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(await readArguments(config)).toEqual(initial);
  await field.fill(JSON.stringify(replacement));
  await field.press('Enter');
  await expect.poll(() => readArguments(config)).toEqual(replacement);
  await expect(field).toHaveAttribute('aria-invalid', 'false');
}

async function checkNewTerminal() {
  const profile = await createIsolatedE2EEnvironment();
  const script = path.join(profile.tempHome, 'record argv.mjs');
  const before = path.join(profile.tempHome, 'initial.json');
  const after = path.join(profile.tempHome, 'updated.json');
  const args = ['bash', '-l', 'two words', '', 'quote"here'];
  const initial = [script, before, 'initial'];
  try {
    await writeFile(script, probe);
    const config = await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({config: {shell: process.execPath, shellArgs: initial}, plugins: [], localPlugins: []})
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    console.log('[argv] Launching Electron with isolated window state');
    const app = await _electron.launch({
      executablePath: pathToBinary,
      args: [...launchArgs, `--user-data-dir=${path.join(profile.tempHome, 'state')}`],
      env: profile.env,
      timeout: 25_000
    });
    try {
      console.log('[argv] Waiting for the first terminal');
      const page = await app.firstWindow({timeout: 15_000});
      page.setDefaultTimeout(10_000);
      await waitForRendererReady(page, 15_000);
      await expect.poll(() => readFile(before, 'utf8').catch(() => null)).toBe(JSON.stringify(['initial']));
      const replacement = [script, after, ...args];
      console.log('[argv] Checking invalid and valid Preferences edits');
      await editArguments(page, config, initial, replacement);
      // Saving the file and the main process applying the watcher revision are separate events.
      await expect.poll(() => app.evaluate(({app}) => app.config.getConfig().shellArgs)).toEqual(replacement);
      console.log('[argv] Checking the new terminal');
      await page.keyboard.press(newTab);
      await expect.poll(() => readFile(after, 'utf8').catch(() => null)).toBe(JSON.stringify(args));
    } finally {
      console.log('[argv] Releasing both terminals');
      await Promise.all([before, after].map((file) => writeFile(`${file}.done`, '')));
      if (app.process().exitCode === null) {
        await withTimeout(app.close(), 10_000);
      }
    }
  } finally {
    await profile.cleanup();
  }
}

// A stalled Playwright transport can also block its own timeout handling.
const deadline = setTimeout(() => {
  throw new Error('[argv] Timed out after 90 seconds');
}, 90_000);
await checkNewTerminal();
clearTimeout(deadline);
console.log('[argv] Verified the saved shell arguments');
