/** @file Measure the Preferences grid in the packaged renderer, including optional cells. */
import path from 'node:path';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from '../e2e/electron-e2e-helpers';

const wideWidth = 1150;
const narrowWidth = 480;

const openPreferences = async (page: Page) => {
  await waitForRendererReady(page, 15_000);
  const shell = page.locator('#core-shell-control');
  await expect
    .poll(async () => {
      if (await shell.count()) return true;
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
      return false;
    })
    .toBe(true);
  await expect(shell).toHaveValue(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
};

const measure = async (page: Page, app: ElectronApplication, width: number) => {
  await app.evaluate(
    ({BrowserWindow}, requestedWidth) => BrowserWindow.getAllWindows()[0].setContentSize(requestedWidth, 740),
    width
  );
  // Chromium zoom can change the CSS viewport relative to the window size.
  const viewport = expect.poll(() => page.evaluate(() => innerWidth));
  await (width === wideWidth ? viewport.toBeGreaterThan(850) : viewport.toBeLessThan(550));
  return page.locator('#settings-result-count').evaluate((status) => {
    const pane = status.closest('section');
    if (!pane) throw new Error('Settings surface missing');
    const rows = [...pane.querySelectorAll('[data-phase]')];
    const positions = (selector: string) =>
      rows.flatMap((row) => Array.from(row.querySelectorAll(selector), (item) => item.getBoundingClientRect().left));
    const controls = 'input, select';
    return {
      labels: positions('label'),
      controls: positions(controls),
      swatches: positions('[aria-hidden="true"]'),
      resets: positions('button'),
      warnings: positions('[role="alert"]'),
      allStacked: rows.every((row) => {
        const boxes = Array.from(row.querySelectorAll('label, input, select, button, [role="alert"]'), (item) =>
          item.getBoundingClientRect()
        );
        return boxes.every((box, index) => index === 0 || box.top >= boxes[index - 1].bottom);
      }),
      overflow:
        pane.scrollWidth > pane.clientWidth ||
        rows.some((row) => row.scrollWidth > row.clientWidth || row.getBoundingClientRect().right > innerWidth)
    };
  });
};

const expectColumn = (positions: number[]) => {
  expect(positions.length).toBeGreaterThan(1);
  expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
};

test('Preferences keeps optional columns aligned and stacks controls inside a narrow pane', async () => {
  const profile = await createIsolatedE2EEnvironment();
  let app: ElectronApplication | undefined;
  try {
    const config = {fontSize: 16, shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', copyOnSelect: true};
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({config})
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    app = await _electron.launch({
      executablePath: pathToBinary,
      args: [
        ...launchArgs,
        ...(process.env.E2E_OZONE_HEADLESS === '1' ? ['--ozone-platform=headless'] : []),
        `--user-data-dir=${path.join(profile.tempHome, 'state')}`
      ],
      env: profile.env,
      timeout: 20_000
    });
    const page = await app.firstWindow({timeout: 15_000});
    await openPreferences(page);
    // Simulate a translated description without convenient word boundaries.
    await page.locator('#core-shell-description').evaluate((node) => {
      node.textContent = 'UnbrokenDescription'.repeat(12);
    });
    const wide = await measure(page, app, wideWidth);
    const narrow = await measure(page, app, narrowWidth);
    for (const column of [wide.labels, wide.controls, wide.swatches, wide.resets, wide.warnings]) expectColumn(column);
    expect(wide.labels[0]).toBeLessThan(wide.controls[0]);
    expect(wide.controls[0]).toBeLessThan(wide.resets[0]);
    expect(wide.resets[0]).toBeLessThan(wide.warnings[0]);
    expect(wide.overflow).toBe(false);
    expect(narrow.allStacked).toBe(true);
    expectColumn([...narrow.labels, ...narrow.controls, ...narrow.resets, ...narrow.warnings]);
    expect(narrow.overflow).toBe(false);
  } finally {
    try {
      if (app) await withTimeout(app.close(), 5000);
    } catch {
      app?.process().kill('SIGKILL');
    } finally {
      await profile.cleanup();
    }
  }
});
