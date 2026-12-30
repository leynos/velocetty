/** @file Drive the terminal quick-edit paste and clipboard IPC handler under a private X server. */
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
import {waitForCondition} from './terminal-restore-probe';

assert.equal(process.env.ISOLATED_CLIPBOARD, '1');
const profile = await createIsolatedE2EEnvironment();
let app;
try {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {quickEdit: true, shell: '/bin/bash', shellArgs: ['--noprofile', '--norc', '-i']},
      plugins: [],
      localPlugins: []
    })
  });
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  app = await _electron.launch({
    executablePath: pathToBinary,
    args: [...launchArgs],
    env: {...profile.env, RUN_E2E: '1'},
    timeout: 20_000
  });
  const page = await app.firstWindow({timeout: 20_000});
  await waitForRendererReady(page, 20_000);

  const files = ["O'Brien $name `end", 'second ‘quoted’'].map((name) => path.join(profile.tempHome, name));
  await Promise.all(files.map((file) => writeFile(file, '', {flag: 'wx'})));
  const uriList = files.map((file) => pathToFileURL(file).href).join('\r\n');
  await app.evaluate(async ({clipboard, ClipboardItem}, list) => {
    await clipboard.write([new ClipboardItem({'text/uri-list': list, 'text/plain': 'wrong text'})]);
  }, uriList);

  await page.locator('.xterm').first().click();
  // Wait for the PTY echo before submitting. The clipboard read is asynchronous.
  // The observer retains only a short suffix and never logs clipboard content.
  const echo = await app.evaluateHandle(({app}) => {
    const [window] = app.getWindows();
    const [session] = window.sessions.values();
    let tail = '';
    const read = (chunk) => {
      tail = (tail + chunk).slice(-512);
    };
    session.on('data', read);
    return {
      ready: () => tail.includes('printf "<%s>"'),
      pasted: () => tail.includes('quoted'),
      detach: () => session.removeListener('data', read)
    };
  });
  try {
    // Renderer readiness precedes the shell accepting interactive input.
    await page.keyboard.insertText('printf "<%s>" ');
    await waitForCondition(() => echo.evaluate((state) => state.ready()), 10_000, 'No initial Bash input echo');
    await page.locator('.xterm').first().click({button: 'right'});
    await waitForCondition(() => echo.evaluate((state) => state.pasted()), 10_000, 'No quick-edit file paste echo');
  } finally {
    await echo.evaluate((state) => {
      state.detach();
    });
    await echo.dispose();
  }
  await page.keyboard.insertText(' > "$HOME/pasted-result"');
  await page.keyboard.press('Enter');
  const result = path.join(profile.tempHome, 'pasted-result');
  const expected = files.map((file) => `<${file}>`).join('');
  await waitForCondition(
    async () => {
      try {
        return (await readFile(result, 'utf8')) === expected;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },
    10_000,
    'Terminal did not receive literal file arguments from quick edit'
  );
} finally {
  if (app) await app.close();
  await profile.cleanup();
}
