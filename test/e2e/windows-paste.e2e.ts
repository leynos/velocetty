/**
 * @file Verify that a Windows paste shortcut reaches one PTY input path.
 *
 * Node drives Playwright here because Bun can stall when attaching to a
 * packaged Electron process on Windows. The menu assertion covers the native
 * accelerator path that Playwright's renderer keystrokes do not exercise.
 */
import {once} from 'node:events';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type ElectronApplication} from 'playwright';
import {expect} from 'playwright/test';

import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';

const probe = `
import {appendFileSync, existsSync, writeFileSync} from 'node:fs';
const file = process.argv[2];
process.stdin.setRawMode?.(true);
process.stdin.on('data', data => appendFileSync(file, data));
writeFileSync(file + '.ready', 'ready');
setInterval(() => {
  if (existsSync(file + '.done')) process.exit(0);
}, 100);
setTimeout(() => process.exit(1), 60_000).unref();
`;

async function releaseRecorder(app: ElectronApplication, record: string) {
  const child = app.process();
  if (child.exitCode !== null) return;
  const exited = once(child, 'exit');
  await writeFile(`${record}.done`, '');
  // Allow the final PTY to exit before asking Electron to close its window.
  try {
    await withTimeout(exited, 5000);
  } catch {
    try {
      await withTimeout(app.close(), 5000);
    } finally {
      if (app.process().exitCode === null) child.kill();
      await withTimeout(exited, 5000);
    }
  }
}

// CDP keyboard events bypass Electron's before-input-event on Windows.
async function pressPaste(app: ElectronApplication) {
  await app.evaluate(({BrowserWindow}) => {
    const [target] = BrowserWindow.getAllWindows();
    target.focus();
    for (const type of ['keyDown', 'keyUp'] as const) {
      target.webContents.sendInputEvent({type, keyCode: 'V', modifiers: ['control', 'shift']});
    }
  });
}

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
      env: {...profile.env, APPDATA: path.dirname(profile.velocettyConfigDir)},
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
      console.log('Verified the Paste menu registration');
      await expect.poll(() => readFile(`${record}.ready`, 'utf8').catch(() => null)).toBe('ready');
      await page.bringToFront();
      await page.locator('.xterm textarea').first().focus();
      const marker = 'paste-once-42';
      const hasMarker = await app.evaluate(async ({clipboard}, text) => {
        await clipboard.writeText(text);
        return (await clipboard.readText()) === text;
      }, marker);
      expect(hasMarker).toBe(true);
      console.log('Recorder and clipboard ready');
      await pressPaste(app);
      await expect.poll(() => readFile(record, 'utf8')).toBe(marker);
      console.log('Verified the first shortcut');
      await pressPaste(app);
      await expect.poll(() => readFile(record, 'utf8')).toBe(marker + marker);
      // A later platform callback must not append a third copy.
      await page.waitForTimeout(200);
      expect(await readFile(record, 'utf8')).toBe(marker + marker);
    } catch (error) {
      console.error('Windows paste assertion failed', error);
      throw error;
    } finally {
      await releaseRecorder(app, record);
    }
  } finally {
    await profile.cleanup();
  }
}

if (process.platform === 'win32') {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw new Error('This test replaces the clipboard and requires a disposable GitHub-hosted runner');
  }
  const deadline = setTimeout(() => {
    throw new Error('Windows paste probe timed out after 90 seconds');
  }, 90_000);
  await checkPasteOnce();
  clearTimeout(deadline);
  console.log('Verified one paste per shortcut on Windows');
}
