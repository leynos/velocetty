/** @file Exercise a real right-click and native menu callback with three live Bash sessions. */
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

import {hasScrollbackLine} from '../testUtils/terminal-observer';

async function reorderTabs(page: Page) {
  const tabs = page.locator('[data-terminal-tab-uid]');
  await expect(tabs).toHaveCount(2);
  const source = tabs.last();
  const uid = await source.getAttribute('data-terminal-tab-uid');
  if (!uid) throw new Error('Missing source tab identity');
  const target = await tabs.first().boundingBox();
  if (!target) throw new Error('Missing destination tab');
  await source.locator('button').first().hover();
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + 2, {steps: 5});
  await page.mouse.up();
  await expect(tabs.first()).toHaveAttribute('data-terminal-tab-uid', uid);
}

async function recordPid(page: Page, home: string, file: string) {
  const output = path.join(home, file);
  await page.keyboard.type(`echo $$ > "$HOME/${file}"`);
  await page.keyboard.press('Enter');
  const pid = () => readFile(output, 'utf8').catch(() => '');
  await expect.poll(pid).toMatch(/^\d+\s*$/);
  return pid();
}

const shellPids = (app: ElectronApplication) =>
  app.evaluate(({BrowserWindow}) =>
    BrowserWindow.getAllWindows()
      .flatMap((win) => Array.from(win.sessions.values(), (session) => session.pty?.pid))
      .toSorted()
  );

async function openSourceTab(page: Page, home: string, splitDestination: boolean) {
  if (splitDestination) {
    await page.keyboard.press('Control+Shift+D');
    await expect(page.locator('.xterm')).toHaveCount(2);
    await recordPid(page, home, 'second-destination');
  }
  await page.keyboard.press('Control+Shift+T');
  await expect(page.locator('.xterm')).toHaveCount(splitDestination ? 3 : 2);
}

async function selectSecondDestination(app: ElectronApplication) {
  // Only substitute native popup selection. The real template and IPC run in both directions.
  await app.evaluate(({Menu}) => {
    Menu.prototype.popup = function () {
      const send = this.items.find((item) => item.label === 'Send to');
      const destinationItem = send?.submenu?.items.find((item) => item.label.startsWith('2 — '));
      if (destinationItem) Reflect.apply(destinationItem.click, destinationItem, []);
    };
  });
}

for (const splitDestination of [false, true]) {
  for (const verticalTabs of [false, true]) {
    test(`Send to moves the clicked shell and its buffer, vertical tabs = ${verticalTabs}, split destination = ${splitDestination}`, async () => {
      test.skip(process.platform !== 'linux', 'Uses Bash and Linux tab shortcuts');
      const profile = await createIsolatedE2EEnvironment();
      try {
        const config = {
          shell: '/bin/bash',
          shellArgs: ['--noprofile', '--norc'],
          verticalTabs: true,
          quickEdit: splitDestination
        };
        const configPath = await profile.seedFile({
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
          await openSourceTab(page, profile.tempHome, splitDestination);
          await active.click();
          const source = await recordPid(page, profile.tempHome, 'source');
          expect(source).not.toBe(destination);
          await reorderTabs(page);
          if (!verticalTabs) {
            // The horizontal strip shares the rail's order after a live switch.
            await writeFile(
              configPath,
              JSON.stringify({config: {...config, verticalTabs: false}, plugins: [], localPlugins: []})
            );
            await expect(page.locator('nav[data-velocetty-vertical-tabs]')).toHaveCount(0);
          }
          await active.click();
          await page.keyboard.type('echo P42 && seq 1 200');
          await page.keyboard.press('Enter');
          await expect.poll(() => hasScrollbackLine(page, 'P42')).toBe(true);
          const original = await active.elementHandle();
          if (!original) throw new Error('Missing source terminal');
          if (!splitDestination) await page.keyboard.press('Control+Shift+D');
          await expect(page.locator('.xterm')).toHaveCount(3);
          const before = await shellPids(app);
          expect(before).toEqual([expect.any(Number), expect.any(Number), expect.any(Number)]);
          await selectSecondDestination(app);
          await original.click({button: 'right', modifiers: splitDestination ? ['Shift'] : []});
          await expect.poll(() => active.evaluate((node, prior) => node === prior, original)).toBe(true);
          await expect
            .poll(() => active.evaluate((node) => node.getBoundingClientRect().left > innerWidth / 2 - 5))
            .toBe(true);
          await expect(active.locator('textarea')).toBeFocused();
          expect(await hasScrollbackLine(page, 'P42')).toBe(true);
          expect(await shellPids(app)).toEqual(before);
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
}
