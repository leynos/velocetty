/** @file Measure the Preferences grid in the packaged renderer, including optional cells. */
import path from 'node:path';
import {_electron, type ElectronApplication, type Locator, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from '../e2e/electron-e2e-helpers';

const wideWidth = 1450;
const narrowWidth = 640;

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

const reserveVerticalRail = async (page: Page) => {
  const toggle = page.locator('#core-verticalTabs-control');
  if (await toggle.count()) {
    await toggle.check();
    await expect(toggle).toBeChecked();
  } else {
    // Standalone builds predate #333. Reserve the same space on the shared
    // surface host as the bundled rail, leaving the grid under test intact.
    await page.locator('#settings-result-count').evaluate((status) => {
      const host = status.closest('section')?.parentElement?.parentElement;
      if (!host) throw new Error('Settings surface host missing');
      host.style.left = 'clamp(150px, 22vw, 280px)';
    });
  }
  await expect
    .poll(() =>
      page
        .locator('#settings-result-count')
        .evaluate((status) => status.closest('section')?.getBoundingClientRect().left)
    )
    .toBeGreaterThan(140);
};

// Long translations must wrap even without convenient word boundaries.
const expectTextToWrap = async (field: Locator) => {
  const result = await field.evaluate((node) => {
    node.textContent = 'LongUnbrokenTranslation'.repeat(12);
    const text = document.createRange();
    text.selectNodeContents(node);
    return {
      lines: text.getClientRects().length,
      clippedHorizontally: node.scrollWidth > node.clientWidth,
      clippedVertically: node.scrollHeight > node.clientHeight
    };
  });
  expect(result.lines).toBeGreaterThan(1);
  expect(result.clippedHorizontally).toBe(false);
  expect(result.clippedVertically).toBe(false);
};

const measure = async (page: Page, app: ElectronApplication, width: number) => {
  await app.evaluate(
    ({BrowserWindow}, requestedWidth) => BrowserWindow.getAllWindows()[0].setContentSize(requestedWidth, 740),
    width
  );
  // Chromium zoom can change the CSS viewport relative to the window size.
  const viewport = expect.poll(() => page.evaluate(() => innerWidth));
  await (width === wideWidth ? viewport.toBeGreaterThan(1080) : viewport.toBeLessThan(680));
  const help = page.locator('#core-shell-description');
  await expectTextToWrap(help);
  await expectTextToWrap(page.locator('[data-phase]', {has: help}).getByRole('alert'));
  return page.locator('#settings-result-count').evaluate((status) => {
    const pane = status.closest('section');
    if (!pane) throw new Error('Settings surface missing');
    const rows = [...pane.querySelectorAll('[data-phase]')];
    const positions = (selector: string) =>
      rows.flatMap((row) => Array.from(row.querySelectorAll(selector), (item) => item.getBoundingClientRect().left));
    const controls = 'input, select';
    return {
      viewportWidth: innerWidth,
      paneWidth: pane.getBoundingClientRect().width,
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

const checkLayouts = async (page: Page, app: ElectronApplication) => {
  const wide = await measure(page, app, wideWidth);
  const narrow = await measure(page, app, narrowWidth);
  for (const column of [wide.labels, wide.controls, wide.swatches, wide.resets, wide.warnings]) expectColumn(column);
  expect(wide.labels[0]).toBeLessThan(wide.controls[0]);
  expect(wide.controls[0]).toBeLessThan(wide.resets[0]);
  expect(wide.resets[0]).toBeLessThan(wide.warnings[0]);

  expect(narrow.allStacked).toBe(true);
  expectColumn([...narrow.labels, ...narrow.controls, ...narrow.resets, ...narrow.warnings]);

  for (const layout of [wide, narrow]) {
    expect(layout.overflow).toBe(false);
  }
  return {wide, narrow};
};

type Layouts = Awaited<ReturnType<typeof checkLayouts>>;

const expectRailWidth = (horizontal: Layouts, vertical: Layouts) => {
  for (const size of ['wide', 'narrow'] as const) {
    expect(vertical[size].viewportWidth).toBe(horizontal[size].viewportWidth);
    const rail = Math.min(280, Math.max(150, horizontal[size].viewportWidth * 0.22));
    expect(Math.abs(horizontal[size].paneWidth - vertical[size].paneWidth - rail)).toBeLessThan(1);
  }
};

test('Preferences aligns and stacks controls with and without a vertical tab rail', async () => {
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
    const horizontal = await checkLayouts(page, app);
    await reserveVerticalRail(page);
    const vertical = await checkLayouts(page, app);
    expectRailWidth(horizontal, vertical);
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
