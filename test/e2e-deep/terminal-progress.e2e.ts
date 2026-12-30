/**
 * @file Exercise OSC 9;4 through the packaged Linux shell, pane badges and tab summary.
 * Run with the deep Electron suite under Xvfb.
 */
import {guideProgressReports} from '../testUtils/guide-progress';
import {_electron, type Locator, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {
  createIsolatedE2EEnvironment,
  readActiveTerminalBuffer,
  resolveLaunchConfig,
  waitForRendererReady
} from '../e2e/electron-e2e-helpers';

// Each PTY has its own reader. Only the shell emits OSC, so a badge cannot
// appear until the input has made a complete round trip through that pane.
const progressShell = String.raw`
  printf 'PROGRESS_READY\n'
  while IFS= read -r report; do
    printf '\033]9;4;%s\007' "$report"
  done
`;

async function report(page: Page, state: string) {
  await page.locator('.term_active .xterm').click();
  await expect(page.locator('.term_active .xterm-helper-textarea')).toBeFocused();
  await page.keyboard.type(state, {delay: 30});
  await page.keyboard.press('Enter');
}

async function checkBadge(badge: Locator, value: number, summary = '') {
  await expect(badge).toBeInViewport();
  const count = summary.match(/(\d+) of (\d+)/);
  const suffix = count ? ` (${count[1]}/${count[2]})` : '';
  await expect(badge).toHaveText(`${value}%${suffix}`);
  await expect(badge).toHaveAttribute('aria-label', `Progress: ${value}%${summary}`);
}

async function checkProgress(page: Page) {
  await waitForRendererReady(page, 15_000);
  await expect.poll(() => readActiveTerminalBuffer(page)).toContain('PROGRESS_READY');
  const tab = page.locator('header output');
  const panes = page.locator('.term_fit > output');
  const [showProgress, clearProgress] = guideProgressReports();
  await report(page, showProgress);
  await expect(tab).toHaveCount(0);
  await checkBadge(panes, 35);

  await page.keyboard.press('Control+Shift+D');
  await expect(page.locator('.term_wrapper')).toHaveCount(2);
  await checkBadge(tab, 35, '; 1 of 2 panes reporting');
  await report(page, '1;20');
  await expect(panes).toHaveCount(2);
  await checkBadge(panes.filter({hasText: '35%'}), 35);
  await checkBadge(page.locator('.term_active > output'), 20);
  await checkBadge(tab, 20, '; 2 of 2 panes reporting');

  await page.keyboard.press('Control+Shift+T');
  await expect(page.locator('nav li')).toHaveCount(2);
  await expect.poll(() => readActiveTerminalBuffer(page)).toContain('PROGRESS_READY');
  await checkBadge(tab, 20, '; 2 of 2 panes reporting');
  await expect(page.getByText('Progress cleared', {exact: true})).toHaveCount(0);
  await tab.click();
  await expect(panes.filter({hasText: '20%'})).toBeInViewport();
  await page.locator('.term_fit:has(> output)').filter({hasText: '20%'}).locator('.xterm').click();
  await expect(page.locator('.term_active > output')).toHaveText('20%');
  await report(page, clearProgress);
  await expect(page.locator('.term_active > span[aria-live="polite"]')).toHaveText('Progress cleared');
  await expect(panes).toHaveCount(1);
  await checkBadge(panes, 35);
  await checkBadge(tab, 35, '; 1 of 2 panes reporting');
  await page.locator('.term_fit:has(> output) .xterm').click();
  await expect(page.locator('.term_active > output')).toHaveText('35%');
  await report(page, clearProgress);
  await expect(panes).toHaveCount(0);
  await expect(tab).toHaveCount(0);
  await expect(page.locator('.term_wrapper')).toHaveCount(3);
}

test('OSC progress follows each split pane and clears its tab summary', async () => {
  test.skip(process.platform !== 'linux', 'Uses Linux shortcuts and Bash');
  const profile = await createIsolatedE2EEnvironment();
  try {
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {shell: '/bin/bash', shellArgs: ['--noprofile', '--norc', '-c', progressShell], webGLRenderer: false},
        plugins: [],
        localPlugins: []
      })
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const headless = process.env.E2E_OZONE_HEADLESS === '1' ? ['--ozone-platform=headless'] : [];
    const app = await _electron.launch({
      executablePath: pathToBinary,
      args: [...launchArgs, ...headless, '--lang=en-US'],
      env: profile.env,
      timeout: 20_000
    });
    try {
      await checkProgress(await app.firstWindow());
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});
