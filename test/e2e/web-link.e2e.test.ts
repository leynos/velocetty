/** @file Check popup denial and activated terminal links in an isolated packaged application. */
import {expect, test} from 'bun:test';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import type {Terminal} from 'xterm';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
import {capture, waitForCondition} from './terminal-restore-probe';

const packagedTest = process.env.RUN_E2E === '1' ? test : test.skip;

// macOS reserves Control-click for the context menu.
const useCommand = process.platform === 'darwin';
const activationKey = useCommand ? 'Meta' : 'Control';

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

type LinkKind = 'bare' | 'OSC 8';

const linkText = (linkKind: LinkKind) =>
  linkKind === 'bare'
    ? 'https://example.org/plain\r\n'
    : '\x1B]8;;https://example.org/labelled\x07Open link\x1B]8;;\x07\r\n';

async function mountLink(page: Page, kind: LinkKind) {
  await page
    .locator('.xterm-screen')
    .first()
    .evaluate(async (element) => {
      // Wait out the initial fit so xterm does not invalidate the hovered link
      // between pointer down and pointer up. Keep the cursor off the link row.
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof globalThis.setTimeout>;
        const observer = new ResizeObserver(() => {
          globalThis.clearTimeout(timer);
          timer = globalThis.setTimeout(() => {
            observer.disconnect();
            requestAnimationFrame(() => resolve());
          }, 500);
        });
        observer.observe(element);
      });
    });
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
      away: screen.top + screen.height / 2,
      secondRow: screen.top + (screen.height * 2.5) / term.rows,
      x: screen.left + (screen.width * 2.5) / term.cols,
      y: screen.top + screen.height / (2 * term.rows)
    };
  }, linkText(kind));
}

async function checkActivation(app: ElectronApplication, page: Page, kind: LinkKind) {
  const opened = await recordBrowserRequests(app);
  const {x, y, secondRow, away} = await mountLink(page, kind);
  const hoverLink = async (row: number) => {
    // A repaint invalidates xterm’s link cache. Reacquire the range before
    // clicking, without ever repeating the activation itself.
    await waitForCondition(
      async () => {
        await page.mouse.move(x, away);
        await page.mouse.move(x, row, {steps: 3});
        return page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve(Boolean(document.querySelector('.xterm-cursor-pointer'))))
              );
            })
        );
      },
      5000,
      'Could not resolve terminal link under pointer'
    );
  };
  await hoverLink(y);
  await page.mouse.click(x, y);
  expect(await opened()).toEqual([]);
  // A rapid out-and-back move can be coalesced on Windows. Use a separate
  // link row so the second click requires a fresh hover and a new range.
  await page.mouse.move(x, (y + secondRow) / 2);
  await page.locator('.xterm-cursor-pointer').first().waitFor({state: 'detached', timeout: 5000});
  await page.keyboard.down(activationKey);
  await hoverLink(secondRow);
  await page.mouse.click(x, secondRow);
  await page.keyboard.up(activationKey);
  await waitForCondition(
    async () => {
      const urls = await opened();
      return urls.length > 0;
    },
    5000,
    'No browser request for the terminal link'
  );
  expect(await opened()).toEqual([kind === 'bare' ? 'https://example.org/plain' : 'https://example.org/labelled']);
}

for (const kind of ['bare', 'OSC 8'] as const)
  packagedTest(
    `denies renderer popups and routes only activated ${kind} links to the external browser`,
    async () => {
      const home = await createIsolatedE2EEnvironment();
      try {
        await home.seedFile({
          configDir: home.velocettyConfigDir,
          fileName: 'config.json5',
          contents: JSON.stringify({config: {webLinksActivationKey: useCommand ? 'meta' : 'ctrl'}})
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
          await checkActivation(app, page, kind);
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
