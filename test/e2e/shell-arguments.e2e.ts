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

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const newTab = process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T';

// A real executable records its argv so quoting or an inherited tail cannot
// pass the test just because the Preferences text happens to look correct.
const probe = `
import {writeFileSync} from 'node:fs';
const [filename, ...args] = process.argv.slice(2);
writeFileSync(filename, JSON.stringify(args));
setInterval(() => {}, 1000);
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
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      await expect.poll(() => readFile(before, 'utf8').catch(() => null)).toBe(JSON.stringify(['initial']));
      const replacement = [script, after, ...args];
      await editArguments(page, config, initial, replacement);
      // Saving the file and the main process applying the watcher revision are separate events.
      await expect.poll(() => app.evaluate(({app}) => app.config.getConfig().shellArgs)).toEqual(replacement);
      await page.keyboard.press(newTab);
      await expect.poll(() => readFile(after, 'utf8').catch(() => null)).toBe(JSON.stringify(args));
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
}

await checkNewTerminal();
