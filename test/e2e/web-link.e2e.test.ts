/** @file Check popup denial and activated terminal links in an isolated packaged application. */
import {hoverTerminalLink, waitForLinkLayout} from './hover-terminal-link';
import {expect, test} from 'bun:test';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import type {Terminal} from '@xterm/xterm';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
import {capture, waitForCondition} from './terminal-restore-probe';

const packagedTest = process.env.RUN_E2E === '1' ? test : test.skip;

// macOS reserves Control-click for the context menu.
const useCommand = process.platform === 'darwin';
const standardKey = useCommand ? 'meta' : 'ctrl';

async function recordBrowserRequests(app: ElectronApplication) {
  // Replace only the OS handoff inside this disposable Electron process.
  const requests = await app.evaluateHandle(({shell}) => {
    const urls: string[] = [];
    shell.openExternal = async (url) => {
      urls.push(url);
    };
    return urls;
  });
  return () => requests.evaluate((urls) => [...urls]);
}

async function checkPopups(app: ElectronApplication, page: Page) {
  const results = await page.evaluate(() =>
    ['', 'about:blank', 'https://example.org/'].map((url) => globalThis.open(url) === null)
  );
  expect(results).toEqual([true, true, true]);
  expect(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length)).toBe(1);
}

const linkSequence = (plain: boolean) =>
  plain ? 'https://example.org/plain\r\n' : '\x1B]8;;https://example.org/labelled\x07Open link\x1B]8;;\x07\r\n';

async function mountLink(page: Page, plain: boolean) {
  await waitForLinkLayout(page);
  await capture.install(page);
  return page.evaluate(async (link) => {
    // SAFETY: The mounted terminal returned by the existing restore probe is xterm's public instance.
    const term = globalThis.__velocettyRestoreCapture?.terminal as Terminal | undefined;
    if (!term) throw new Error('No active xterm instance');
    // Isolate the link from the initial shell prompt and keep the cursor
    // several rows below it so a cursor redraw cannot replace the hover.
    await new Promise<void>((resolve) =>
      term.write(`\x1B[?1049h\x1B[2J\x1B[H${link}\x1B[3;1H${link}\x1B[6;1H`, resolve)
    );
    const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
    if (!screen) throw new Error('No mounted terminal screen');
    return {
      dragEnd: screen.left + (screen.width * 7.5) / term.cols,
      away: screen.top + screen.height / 2,
      secondRow: screen.top + (screen.height * 2.5) / term.rows,
      x: screen.left + (screen.width * 2.5) / term.cols,
      y: screen.top + screen.height / (2 * term.rows)
    };
  }, linkSequence(plain));
}

async function selectWithShift(page: Page, point: Awaited<ReturnType<typeof mountLink>>) {
  await page.keyboard.down('Shift');
  try {
    await page.mouse.down();
    try {
      await page.mouse.move(point.dragEnd, point.y, {steps: 8});
    } finally {
      await page.mouse.up();
    }
  } finally {
    await page.keyboard.up('Shift');
  }
  const selected = await page.evaluate(() => {
    // SAFETY: mountLink verified this public xterm instance before the drag.
    const terminal = globalThis.__velocettyRestoreCapture?.terminal as Terminal | undefined;
    return terminal?.getSelection();
  });
  return selected;
}

async function checkActivation(
  app: ElectronApplication,
  page: Page,
  activationKey: 'Meta' | 'Control' | 'Shift',
  plain: boolean
) {
  const opened = await recordBrowserRequests(app);
  const point = await mountLink(page, plain);
  const {x, y, secondRow, away} = point;
  await hoverTerminalLink(page, {x, y, away});
  if (activationKey === 'Shift') {
    // Shift extends an existing anchor in xterm. Without one, a drag
    // may leave no selection but must still never activate the URL.
    await selectWithShift(page, point);
    expect(await opened()).toEqual([]);
    await hoverTerminalLink(page, {x, y, away});
    await page.mouse.click(x, y);
    await hoverTerminalLink(page, {x, y, away});
    const text = await selectWithShift(page, point);
    expect(text).toContain(plain ? 'ps:' : 'n l');
    expect(await opened()).toEqual([]);
    await hoverTerminalLink(page, {x, y, away});
  }
  await page.mouse.click(x, y);
  expect(await opened()).toEqual([]);
  // A rapid out-and-back move can be coalesced on Windows. Use a separate
  // link row so the second click requires a fresh hover and a new range.
  await page.mouse.move(x, (y + secondRow) / 2);
  await page.locator('.xterm-cursor-pointer').first().waitFor({state: 'detached', timeout: 5000});
  if (activationKey === 'Shift') await page.mouse.click(x, (y + secondRow) / 2);
  await page.keyboard.down(activationKey);
  await hoverTerminalLink(page, {x, y: secondRow, away});
  await page.mouse.click(x, secondRow);
  await page.keyboard.up(activationKey);
  await waitForCondition(
    async () => {
      const urls = await opened();
      return urls.length > 0;
    },
    5000,
    'No browser request for the activated terminal link'
  );
  expect(await opened()).toEqual([plain ? 'https://example.org/plain' : 'https://example.org/labelled']);
}

for (const [key, plain] of [
  [useCommand ? 'Meta' : 'Control', false],
  [useCommand ? 'Meta' : 'Control', true],
  ['Shift', true],
  ['Shift', false]
] as const) {
  packagedTest(
    `denies popups and requires ${key} for ${plain ? 'plain' : 'OSC 8'} links after a prior click`,
    async () => {
      const home = await createIsolatedE2EEnvironment();
      try {
        await home.seedFile({
          configDir: home.velocettyConfigDir,
          fileName: 'config.json5',
          contents: JSON.stringify({
            config: {verticalTabs: plain, webLinksActivationKey: key === 'Shift' ? 'shift' : standardKey}
          })
        });
        const {pathToBinary, launchArgs} = resolveLaunchConfig();
        const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: home.env});
        try {
          const page = await app.firstWindow();
          console.info('Terminal links: wait for renderer');
          await waitForRendererReady(page, 30_000);
          console.info('Terminal links: check popup denial');
          await checkPopups(app, page);
          console.info('Terminal links: check browser handoff');
          await checkActivation(app, page, key, plain);
        } finally {
          console.info('Terminal links: close isolated window');
          await app.close();
        }
      } finally {
        await home.cleanup();
      }
    },
    60_000
  );
}
