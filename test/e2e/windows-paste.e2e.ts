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
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {expect} from 'playwright/test';

import {
  createIsolatedE2EEnvironment,
  readActiveTerminalBuffer,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from './electron-e2e-helpers';

const probe = `
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
const file = process.argv[2];
process.stdin.setRawMode?.(true);
// The warm-up key is removed from the file before the measured presses.
process.stdin.on('data', data => {
  appendFileSync(file, data);
  if (readFileSync(file, 'utf8') === 'paste-once-42'.repeat(3) + 'first-distinct-second-distinct') process.stdout.write('\\x1B[?2004h\\r\\nBRACKETED');
});
process.stdout.write('ready');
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
  await app
    .evaluate(({BrowserWindow}) => {
      const [target] = BrowserWindow.getAllWindows();
      const contents = target.webContents;
      const keys: string[] = [];
      contents.once('before-input-event', (event, input) => {
        keys.push(input.type, input.key, String(event.defaultPrevented));
      });
      for (const type of ['keyDown', 'keyUp'] as const) {
        target.webContents.sendInputEvent({type, keyCode: 'V', modifiers: ['control', 'shift']});
      }
      return {focused: target.isFocused(), keys};
    })
    .then((status) => console.log('Native shortcut', status));
}

async function focusRecorder(app: ElectronApplication, record: string) {
  const page = await app.firstWindow({timeout: 15_000});
  await waitForRendererReady(page, 15_000);
  const menuPaste = await app.evaluate(({Menu}) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('velocetty-edit-paste');
    return {enabled: item?.enabled, registered: item?.registerAccelerator, shortcut: item?.accelerator};
  });
  expect(menuPaste).toEqual({enabled: true, registered: false, shortcut: 'ctrl+shift+v'});
  console.log('Verified the Paste menu registration');
  await expect.poll(() => readFile(`${record}.ready`, 'utf8').catch(() => null)).toBe('ready');
  await page.bringToFront();
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].focus());
  await page.locator('.xterm').first().click();
  await expect(page.locator('.xterm textarea').first()).toBeFocused();
  // Establish that ConPTY accepts input before measuring either paste.
  await page.keyboard.type('x');
  await expect.poll(() => readFile(record, 'utf8')).toBe('x');
  await writeFile(record, '');
  console.log('Verified keyboard input at the shell');
  page.on('console', (msg) => {
    if (msg.text() === 'Paste event received') console.log(msg.text());
  });
  await page.evaluate(() => {
    globalThis.addEventListener('paste', () => console.log('Paste event received'), true);
  });
  return page;
}

// Observe each main-process write independently of ConPTY chunking or echo.
async function observeWrites(app: ElectronApplication) {
  return app.evaluateHandle(({BrowserWindow}) => {
    const session = [...BrowserWindow.getAllWindows()[0].sessions.values()].at(-1);
    if (!session?.pty) throw new Error('Expected a live recording shell');
    const writes: string[] = [];
    const write = session.write.bind(session);
    session.write = (text: string) => {
      writes.push(text);
      write(text);
    };
    return () => writes;
  });
}

// The DOM event precedes the queued file-list and text reads. Only change
// the clipboard once the exact payload has reached the recorded PTY.
async function pasteInOrder(
  app: ElectronApplication,
  writes: Awaited<ReturnType<typeof observeWrites>>,
  previous: readonly string[],
  text: string
) {
  await app.evaluate(({clipboard}, value) => clipboard.writeText(value), text);
  await pressPaste(app);
  await expect.poll(() => writes.evaluate((read) => read())).toEqual([...previous, text]);
}

async function checkBracketedPaste(app: ElectronApplication, page: Page) {
  await expect.poll(() => readActiveTerminalBuffer(page)).toContain('BRACKETED');
  await app.evaluate(({clipboard}) => clipboard.writeText('first\nsecond\n'));
  await pressPaste(app);
}

async function checkSplitPaste(app: ElectronApplication, page: Page, record: string) {
  await app.evaluate(({clipboard}) => clipboard.writeText('paste-once-42'));
  await writeFile(record + '.ready', '');
  await page.keyboard.press('Control+Shift+D');
  await expect(page.locator('.xterm')).toHaveCount(2);
  await expect(page.locator('.term_active textarea')).toBeFocused();
  await expect.poll(() => readFile(record + '.ready', 'utf8')).toBe('ready');
  const split = await observeWrites(app);
  await app.evaluate(({Menu, BrowserWindow}) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('velocetty-edit-paste');
    if (!item) throw new Error('Paste menu is missing');
    const target = BrowserWindow.getAllWindows()[0];
    // MenuItem.click takes the focused contents last, unlike a template callback.
    item.click({}, target, target.webContents);
  });
  await expect.poll(() => split.evaluate((read) => read())).toEqual(['paste-once-42']);
  await app.evaluate(({clipboard}) => clipboard.writeText('first\nsecond'));
  await pressPaste(app);
  await expect.poll(() => split.evaluate((read) => read())).toEqual(['paste-once-42', 'first\rsecond']);
  await app.evaluate(async ({clipboard, ClipboardItem}) => {
    await clipboard.write([
      new ClipboardItem({'text/uri-list': 'file:///C:/paste%20fixture.txt', 'text/plain': 'wrong text'})
    ]);
  });
  await pressPaste(app);
  await expect
    .poll(() => split.evaluate((read) => read()))
    .toEqual(['paste-once-42', 'first\rsecond', String.raw`"C:\paste fixture.txt"`]);
  await page.keyboard.press('Control+,');
  const search = page.locator('input[type="search"]');
  await search.focus();
  await search.pressSequentially('shells');
  await search.press('Backspace');
  await expect(search).toHaveValue('shell');
  await search.press('Control+a');
  await app.evaluate(({clipboard}) => clipboard.writeText('font'));
  await pressPaste(app);
  await expect(search).toHaveValue('font');
  expect(await split.evaluate((read) => read())).toHaveLength(3);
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
      const page = await focusRecorder(app, record);
      const marker = 'paste-once-42';
      const hasMarker = await app.evaluate(async ({clipboard}, text) => {
        await clipboard.writeText(text);
        return (await clipboard.readText()) === text;
      }, marker);
      expect(hasMarker).toBe(true);
      const writes = await observeWrites(app);
      await pressPaste(app);
      await expect.poll(() => readFile(record, 'utf8')).toBe(marker);
      console.log('Verified the first shortcut');
      await pressPaste(app);
      await pressPaste(app);
      await expect.poll(() => readFile(record, 'utf8')).toBe(marker.repeat(3));
      const firstDistinct = 'first-distinct-';
      const secondDistinct = 'second-distinct';
      const markers = [marker, marker, marker];
      await pasteInOrder(app, writes, markers, firstDistinct);
      await pasteInOrder(app, writes, [...markers, firstDistinct], secondDistinct);
      const sequence = marker.repeat(3) + firstDistinct + secondDistinct;
      await expect.poll(() => readFile(record, 'utf8')).toBe(sequence);
      // A delayed platform callback must not append another copy.
      await page.waitForTimeout(200);
      expect(await readFile(record, 'utf8')).toBe(sequence);
      await checkBracketedPaste(app, page);
      const payloads = [...markers, firstDistinct, secondDistinct, '\x1B[200~first\rsecond\r\x1B[201~'];
      await expect.poll(() => writes.evaluate((read) => read())).toEqual(payloads);
      await checkSplitPaste(app, page, record);
      expect(await writes.evaluate((read) => read())).toEqual(payloads);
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
