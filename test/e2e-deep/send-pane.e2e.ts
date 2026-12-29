/** @file Exercise a real right-click and native menu callback with two live Bash sessions. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

async function recordPid(page: Page, home: string, file: string) {
  const output = path.join(home, file);
  await page.keyboard.type(`echo $$ > "$HOME/${file}"`);
  await page.keyboard.press('Enter');
  const pid = () => readFile(output, 'utf8').catch(() => '');
  await expect.poll(pid).toMatch(/^\d+\s*$/);
  return pid();
}

for (const verticalTabs of [false, true]) {
  test(`Send to moves the clicked shell and its buffer, vertical tabs = ${verticalTabs}`, async () => {
    test.skip(process.platform !== 'linux', 'Uses Bash and Linux tab shortcuts');
    const profile = await createIsolatedE2EEnvironment();
    try {
      const config = {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc'], verticalTabs, quickEdit: false};
      await profile.seedFile({
        configDir: profile.velocettyConfigDir,
        fileName: 'config.json5',
        contents: JSON.stringify({config, plugins: [], localPlugins: []})
      });
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
      try {
        const page = await app.firstWindow();
        await waitForRendererReady(page, 15_000);
        const active = page.locator('.term_active .xterm');
        await active.click();
        const destination = await recordPid(page, profile.tempHome, 'destination');
        await page.keyboard.press('Control+Shift+T');
        await expect(page.locator('.xterm')).toHaveCount(2);
        await active.click();
        const source = await recordPid(page, profile.tempHome, 'source');
        expect(source).not.toBe(destination);
        const original = await active.elementHandle();
        if (!original) throw new Error('Missing source terminal');
        await page.keyboard.press('Control+Shift+D');
        await expect(page.locator('.xterm')).toHaveCount(3);
        // Only substitute native popup selection. The real template and IPC run in both directions.
        await app.evaluate(({Menu}) => {
          Menu.prototype.popup = function () {
            const send = this.items.find((item) => item.label === 'Send to');
            const first = send?.submenu?.items.find((item) => item.label.startsWith('1 — '));
            if (first) Reflect.apply(first.click, first, []);
          };
        });
        await original.click({button: 'right'});
        await expect.poll(() => active.evaluate((node, prior) => node === prior, original)).toBe(true);
        await expect
          .poll(() => active.evaluate((node) => node.getBoundingClientRect().left > innerWidth / 2 - 5))
          .toBe(true);
        await expect(active.locator('textarea')).toBeFocused();
        expect(await recordPid(page, profile.tempHome, 'moved')).toBe(source);
        await expect(page.locator('.xterm')).toHaveCount(3);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  });
}
