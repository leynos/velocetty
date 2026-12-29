/**
 * @file Verify that a Windows paste shortcut reaches one PTY input path.
 *
 * Node drives Playwright here because Bun can stall when attaching to a
 * packaged Electron process on Windows. The menu assertion covers the native
 * accelerator path that Playwright's renderer keystrokes do not exercise.
 */
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import {expect} from 'playwright/test';

import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';

const probe = `
import {appendFileSync, existsSync} from 'node:fs';
const file = process.argv[2];
process.stdin.setRawMode?.(true);
process.stdin.on('data', data => appendFileSync(file, data));
const timer = setInterval(() => {
  if (existsSync(file + '.done')) clearInterval(timer);
}, 100);
setTimeout(() => clearInterval(timer), 60_000).unref();
`;

async function checkPasteOnce() {
  const profile = await createIsolatedE2EEnvironment();
  const script = path.join(profile.tempHome, 'record-paste.mjs');
  const record = path.join(profile.tempHome, 'paste-input.txt');
  try {
    await writeFile(script, probe);
    await writeFile(record, '');
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {shell: process.execPath, shellArgs: [script, record], disableAutoUpdates: true},
        plugins: [],
        localPlugins: []
      })
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({
      executablePath: process.env.VELOCETTY_E2E_BINARY ?? pathToBinary,
      args: [...launchArgs, `--user-data-dir=${path.join(profile.tempHome, 'state')}`],
      env: {...profile.env, APPDATA: profile.tempHome},
      timeout: 25_000
    });
    try {
      const page = await app.firstWindow({timeout: 15_000});
      await waitForRendererReady(page, 15_000);
      const menuPaste = await app.evaluate(
        ({Menu}) =>
          Menu.getApplicationMenu()
            ?.items.find((item) => item.label === 'Edit')
            ?.submenu?.items.find((item) => item.role === 'paste')?.registerAccelerator
      );
      expect(menuPaste).toBe(false);
      await page.locator('.xterm textarea').first().focus();
      const marker = 'paste-once-42';
      await app.evaluate(({clipboard}, text) => clipboard.writeText(text), marker);
      await page.keyboard.press('Control+Shift+V');
      await expect.poll(() => readFile(record, 'utf8')).toBe(marker);
      await page.keyboard.press('Control+Shift+V');
      await expect.poll(() => readFile(record, 'utf8')).toBe(marker + marker);
      // A later platform callback must not append a third copy.
      await page.waitForTimeout(200);
      expect(await readFile(record, 'utf8')).toBe(marker + marker);
    } finally {
      await writeFile(`${record}.done`, '');
      if (app.process().exitCode === null) await withTimeout(app.close(), 10_000);
    }
  } finally {
    await profile.cleanup();
  }
}

if (process.platform === 'win32') {
  const deadline = setTimeout(() => {
    throw new Error('Windows paste probe timed out after 90 seconds');
  }, 90_000);
  await checkPasteOnce();
  clearTimeout(deadline);
  console.log('Verified one paste per shortcut on Windows');
}
