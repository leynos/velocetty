/**
 * @file Exercise mounted OSC 52 consent and disposal with synthetic clipboard IPC.
 * Run under Linux Xvfb. No sequence is emitted before both fake ports are bound.
 */
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {
  createIsolatedE2EEnvironment,
  readActiveTerminalBuffer,
  resolveLaunchConfig,
  waitForRendererReady
} from '../e2e/electron-e2e-helpers';

const shell = String.raw`
  stty raw -echo
  printf 'PANE_READY\r\n'
  IFS= read -r -n 1 trigger
  if [[ "$trigger" == z ]]; then
    printf 'OTHER_PANE_CLEAN\r\n'
    exec cat
  fi
  if [[ "$trigger" != x ]]; then
    printf 'UNEXPECTED_INPUT\r\n'
    exec cat
  fi
  printf '\033]52;c;YQ==\007\033]52;c;?\007PARSED\r\n'
  while IFS= read -r -n 1 input; do
    printf '%02x' "'$input"
  done
`;

type Decision = 'mixed' | 'off' | 'write' | 'approve' | 'refuse' | 'close';

async function syntheticClipboard(app: ElectronApplication) {
  return app.evaluateHandle(({ipcMain}) => {
    const calls: string[] = [];
    ipcMain.removeHandler('clipboard.readText');
    ipcMain.removeHandler('clipboard.writeText');
    ipcMain.handle('clipboard.readText', () => {
      calls.push('read');
      return 'b';
    });
    ipcMain.handle('clipboard.writeText', (_event, text: string) => {
      calls.push(text);
    });
    return calls;
  });
}

async function exercise(app: ElectronApplication, decision: Decision) {
  const page = await app.firstWindow();
  await waitForRendererReady(page, 15_000);
  const calls = await syntheticClipboard(app);
  try {
    await expect.poll(() => readActiveTerminalBuffer(page)).toContain('PANE_READY');
    await page.keyboard.press(decision === 'mixed' ? 'Control+Shift+Y' : 'Control+Shift+D');
    await expect(page.locator('.term_wrapper')).toHaveCount(2);
    await expect.poll(() => readActiveTerminalBuffer(page)).toContain('PANE_READY');
    await page.locator('.term_active .xterm').click();
    await page.keyboard.type('x');
    if (decision === 'mixed') {
      await expect.poll(() => readActiveTerminalBuffer(page)).toContain('PARSED');
      await expect.poll(() => calls.jsonValue()).toEqual(['a']);
      await page.locator('.term_fit:not(.term_active) > .term_wrapper .xterm').click();
      await expect.poll(() => readActiveTerminalBuffer(page)).not.toContain('PARSED');
      await page.keyboard.type('x');
    } else if (decision !== 'off' && decision !== 'write') await decide(page, decision);
    if (decision !== 'close') await expect.poll(() => readActiveTerminalBuffer(page)).toContain('PARSED');
    await expect(page.locator('dialog[data-osc52]')).toHaveCount(0);
    if (decision === 'approve') {
      const reply = Buffer.from('\x1B]52;c;Yg==\x1B\\').toString('hex');
      await expect
        .poll(async () => {
          const lines = await readActiveTerminalBuffer(page);
          return lines.join('');
        })
        .toContain(reply);
      // The first byte received by the other shell must be our marker.
      // A duplicated reply starts with ESC and takes the failure branch.
      await page.locator('.term_fit:not(.term_active) > .term_wrapper .xterm').click();
      await page.keyboard.type('z');
      await expect.poll(() => readActiveTerminalBuffer(page)).toContain('OTHER_PANE_CLEAN');
    }
    const expected = {mixed: ['a'], off: [], write: ['a'], approve: ['a', 'read'], refuse: ['a'], close: ['a']};
    expect(await calls.jsonValue()).toEqual(expected[decision]);
  } finally {
    await calls.dispose();
  }
}

async function decide(page: Page, decision: 'approve' | 'refuse' | 'close') {
  const dialog = page.locator('.term_active dialog[data-osc52]');
  await expect(dialog).toBeVisible();
  await expect(page.locator('dialog[data-osc52]')).toHaveCount(1);
  if (decision === 'close') {
    await page.keyboard.press('Control+Shift+W');
    await expect(page.locator('.term_wrapper')).toHaveCount(1);
    return;
  }
  await dialog.getByRole('button', {name: decision === 'approve' ? 'Send once' : 'Deny'}).click();
  await expect(page.locator('.term_active .xterm-helper-textarea')).toBeFocused();
}

for (const decision of ['mixed', 'off', 'write', 'approve', 'refuse', 'close'] as const) {
  test(`OSC 52 pane decision: ${decision}`, async () => {
    test.skip(process.platform !== 'linux', 'Uses Bash and Linux shortcuts');
    const profile = await createIsolatedE2EEnvironment();
    try {
      const osc52 = {mixed: 'off', off: 'off', write: 'write', approve: 'ask', refuse: 'ask', close: 'ask'}[decision];
      const mixed =
        decision === 'mixed'
          ? {
              defaultProfile: 'restricted',
              profiles: [
                {name: 'restricted', config: {osc52: 'off'}},
                {name: 'writer', config: {osc52: 'write'}}
              ]
            }
          : {};
      await profile.seedFile({
        configDir: profile.velocettyConfigDir,
        fileName: 'config.json5',
        contents: JSON.stringify({
          config: {
            shell: '/bin/bash',
            shellArgs: ['--noprofile', '--norc', '-c', shell],
            webGLRenderer: false,
            osc52,
            ...mixed
          },
          keymaps: decision === 'mixed' ? {'pane:splitRight:writer': 'ctrl+shift+y'} : {},
          plugins: [],
          localPlugins: []
        })
      });
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      const app = await _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs, '--lang=en-US'],
        env: profile.env
      });
      try {
        await exercise(app, decision);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  });
}
