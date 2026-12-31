/**
 * @file Check Linux arrow input at the packaged PTY and main-process command boundaries.
 * Run with the deep Electron suite under Xvfb, using the shipped Linux keymap.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type ElectronApplication} from 'playwright';
import {expect, test} from 'playwright/test';
import {
  createIsolatedE2EEnvironment,
  readActiveTerminalBuffer,
  resolveLaunchConfig,
  waitForRendererReady
} from '../e2e/electron-e2e-helpers';

async function exerciseKeys(app: ElectronApplication, home: string, plainLeft: string) {
  const page = await app.firstWindow();
  await waitForRendererReady(page, 15_000);
  await expect.poll(() => readActiveTerminalBuffer(page)).toContain('ARROWS_READY');
  const input = page.locator('.xterm-helper-textarea');
  await input.focus();
  await expect(input).toBeFocused();
  const browserWindow = await app.browserWindow(page);
  const commands = await browserWindow.evaluateHandle((window) => {
    const seen: string[] = [];
    window.rpc.on('command', (id: string) => seen.push(id));
    return seen;
  });
  try {
    // A plain arrow proves the PTY mode switch reached the input encoder.
    await page.keyboard.press('ArrowLeft');
    for (const direction of ['Left', 'Up', 'Right', 'Down']) {
      await page.keyboard.press(`Alt+Arrow${direction}`);
    }
    // Linux ships no bare Alt+arrow shortcut. Use an admitted Linux binding
    // to check that the command runs once and its keystroke stays out of the PTY.
    await page.keyboard.press('Control+Shift+F');
    await expect(page.getByLabel('Search', {exact: true})).toBeVisible();
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    await input.focus();
    // A trailing printable byte fences the assertions behind the shortcut.
    await page.keyboard.press('x');
    const expected = `${plainLeft}\x1B[1;3D\x1B[1;3A\x1B[1;3C\x1B[1;3Bx`;
    await expect
      .poll(() => readFile(path.join(home, 'arrow-input'), 'hex'))
      .toBe(Buffer.from(expected).toString('hex'));
    expect(await commands.jsonValue()).toEqual(['editor:search']);
  } finally {
    await commands.dispose();
    await browserWindow.dispose();
  }
}

for (const application of [false, true]) {
  const mode = application ? 'application' : 'normal';
  test(`Linux ${mode} cursor keys preserve Alt and dispatch search once`, async () => {
    test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires Linux X11');
    const profile = await createIsolatedE2EEnvironment();
    try {
      const script = `stty raw -echo && printf '\\033[?1${application ? 'h' : 'l'}ARROWS_READY\\r\\n' && exec cat > "$HOME/arrow-input"`;
      await profile.seedFile({
        fileName: 'config.json5',
        configDir: profile.velocettyConfigDir,
        contents: JSON.stringify({
          config: {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc', '-c', script], webGLRenderer: false},
          plugins: [],
          localPlugins: []
        })
      });
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
      try {
        await exerciseKeys(app, profile.tempHome, application ? '\x1BOD' : '\x1B[D');
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  });
}
