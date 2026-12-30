/** @file Exercises link activation and context actions through Electron. */
import {hoverTerminalLink, waitForLinkLayout} from './hover-terminal-link';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import {writeTerminalLink, readSelection, exercisePointerInput} from './terminal-link-probe';
import {isString} from '@shared/types/guards';
import {createIsolatedE2EEnvironment, waitForRendererReady} from './electron-e2e-helpers';
import {waitForCondition} from './terminal-restore-probe';

const e2eTest = process.env.RUN_E2E === '1' ? test : test.skip;
const destination = 'https://example.org/a%2Fb?q=One#L42';
const label = 'Build log ✓';
const anchorLabel = 'https://label.example.org/visible';
const electronBinary: unknown = createRequire(import.meta.url)('electron');
if (!isString(electronBinary)) throw new Error('Expected installed Electron binary');
const launchArgs =
  process.platform === 'linux'
    ? ['--no-sandbox', '--disable-setuid-sandbox', 'dist/app/e2e-entry.mjs']
    : ['dist/app/e2e-entry.mjs'];

async function assertNavigationDrops(app: ElectronApplication) {
  const file = 'file:///C:/example%20file.txt';
  const result = await app.evaluate(
    ({BrowserWindow}, urls) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const messages: unknown[] = [];
      let prevented = 0;
      const send = contents.send;
      // Observe the real RPC envelope without typing the drops into a live shell.
      contents.send = (_channel: string, message: unknown) => {
        messages.push(message);
      };
      try {
        for (const url of urls) {
          // Electron normally supplies a native event. Only cancellation is needed here.
          Reflect.apply(contents.emit, contents, ['will-navigate', {preventDefault: () => prevented++}, url]);
        }
        return {prevented, messages};
      } finally {
        contents.send = send;
      }
    },
    [file, destination, 'about:blank']
  );
  expect(result).toEqual({
    // The drop policy cancels about:blank as well, but forwards only supported inputs.
    prevented: 3,
    messages: [
      {ch: 'session data send', data: {uid: null, data: fileURLToPath(file), escaped: true}},
      {ch: 'session data send', data: {uid: null, data: destination, escaped: true}}
    ]
  });
}

const recordExternalActions = async (electron: ElectronApplication) => {
  await electron.evaluate(({Menu, shell}) => {
    const buildMenu = Menu.buildFromTemplate;
    shell.openExternal = async (url) => {
      // SAFETY: this test is the only writer of the JSON array in this isolated Electron process.
      const opened = JSON.parse(process.env.VELOCETTY_E2E_LINK_OPENS ?? '[]') as string[];
      process.env.VELOCETTY_E2E_LINK_OPENS = JSON.stringify([...opened, url]);
    };
    Menu.buildFromTemplate = (template) => {
      const menu = buildMenu(template);
      process.env.VELOCETTY_E2E_LINK_LABELS = JSON.stringify(menu.items.map((item) => item.label));
      if (process.env.VELOCETTY_E2E_LINK_ACTION === 'Dismiss') {
        menu.once('menu-will-show', () => {
          // Close the real native menu after the platform enters its popup loop.
          setImmediate(() => menu.closePopup());
        });
        menu.once('menu-will-close', () => {
          process.env.VELOCETTY_E2E_MENU_CLOSED = 'yes';
        });
        return menu;
      }
      Object.defineProperty(menu, 'popup', {
        value: () => {
          const selected = process.env.VELOCETTY_E2E_LINK_ACTION;
          const item = menu.items.find((entry) => entry.label === selected);
          if (!item?.click) return;
          // SAFETY: link menu callbacks ignore Electron's optional click context.
          (item.click as () => void)();
        }
      });
      return menu;
    };
  });
};

const openedUrls = (electron: ElectronApplication): Promise<string[]> =>
  electron.evaluate(() => {
    // SAFETY: the patched external opener writes only string URLs to this JSON array.
    return JSON.parse(process.env.VELOCETTY_E2E_LINK_OPENS ?? '[]') as string[];
  });

const waitForOpenCount = (electron: ElectronApplication, count: number): Promise<void> =>
  waitForCondition(
    async () => {
      const opened = await openedUrls(electron);
      return opened.length === count;
    },
    5000,
    `Expected ${count} external opens`
  );

/** Writes through the mounted xterm and returns a pointer inside its new link. */
async function checkWrappedMenu(app: ElectronApplication, page: Page) {
  const wrapped = 'https://example.org/' + 'segment/'.repeat(30) + 'end';
  const point = await writeTerminalLink(page, wrapped, 0, true);
  const before = await openedUrls(app);
  const initialClipboard = await app.evaluate(({clipboard}) => clipboard.readText());
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Dismiss';
    process.env.VELOCETTY_E2E_MENU_CLOSED = '';
  });
  if (process.platform === 'darwin') await page.keyboard.down('Control');
  await page.mouse.click(point.x, point.y, {button: process.platform === 'darwin' ? 'left' : 'right'});
  if (process.platform === 'darwin') await page.keyboard.up('Control');
  await waitForCondition(
    async () => (await app.evaluate(() => process.env.VELOCETTY_E2E_MENU_CLOSED)) === 'yes',
    5000,
    'Native context menu did not close'
  );
  expect(await readSelection(page, 0)).toBe('unrelated');
  expect(await app.evaluate(({clipboard}) => clipboard.readText())).toBe(initialClipboard);
  expect(await app.evaluate(() => JSON.parse(process.env.VELOCETTY_E2E_LINK_LABELS ?? '[]'))).toEqual([
    'Open',
    'Copy URL'
  ]);
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
  });
  await page.mouse.click(point.x, point.y, {button: 'right'});
  await waitForCondition(
    async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === wrapped,
    5000,
    'Wrapped plain URL was not preserved'
  );
  expect(await readSelection(page, 0)).toBe('unrelated');
  await exercisePointerInput(page);
  expect(await openedUrls(app)).toEqual(before);
}

const assertTerminalActions = async (app: ElectronApplication, page: Page, windows: number): Promise<void> => {
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
  });
  await waitForLinkLayout(page);
  // Put synthetic links in the alternate buffer, clear of the shell prompt.
  const plainPointer = await writeTerminalLink(page, `\u001B[?1049h\u001B[2J\u001B[3;1H${destination}`);
  await page.mouse.click(plainPointer.x, plainPointer.y, {button: 'right'});
  await waitForCondition(
    async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === destination,
    5000,
    'Terminal Copy URL did not write the destination'
  );
  expect(await app.evaluate(() => JSON.parse(process.env.VELOCETTY_E2E_LINK_LABELS ?? '[]'))).toEqual([
    'Open',
    'Copy URL'
  ]);
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Open';
  });
  await page.mouse.click(plainPointer.x, plainPointer.y, {button: 'right'});
  await waitForOpenCount(app, 2);
  await hoverTerminalLink(page, plainPointer);
  await page.mouse.click(plainPointer.x, plainPointer.y);
  await waitForOpenCount(app, 3);
  const osc = `\u001B]8;;${destination}\u0007${label}\u001B]8;;\u0007`;
  const oscPointer = await writeTerminalLink(page, osc);
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy link text';
  });
  await page.mouse.click(oscPointer.x, oscPointer.y, {button: 'right'});
  await waitForCondition(
    async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === label,
    5000,
    'OSC 8 Copy link text did not write the visible label'
  );
  expect(await openedUrls(app)).toEqual([destination, destination, destination]);
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Open';
  });
  await page.mouse.click(oscPointer.x, oscPointer.y, {button: 'right'});
  await waitForOpenCount(app, 4);
  await hoverTerminalLink(page, oscPointer);
  await page.mouse.click(oscPointer.x, oscPointer.y);
  await waitForOpenCount(app, 5);
  expect(await openedUrls(app)).toEqual([destination, destination, destination, destination, destination]);
  expect(app.windows()).toHaveLength(windows);

  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Open';
    process.env.VELOCETTY_E2E_LINK_LABELS = '';
  });
  const ordinaryPointer = await writeTerminalLink(page, 'ordinary text');
  await page.mouse.click(ordinaryPointer.x, ordinaryPointer.y, {button: 'right'});
  await waitForCondition(
    async () => (await app.evaluate(() => process.env.VELOCETTY_E2E_LINK_LABELS ?? '')) !== '',
    5000,
    'Ordinary text context menu did not open'
  );
  expect(await openedUrls(app)).toHaveLength(5);
};

const assertPaneTargets = async (app: ElectronApplication, page: Page) => {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+d' : 'Control+Shift+d');
  await page.locator('.term_wrapper .xterm-screen').nth(1).waitFor({state: 'visible', timeout: 10_000});
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
  });
  for (const pane of [0, 1]) {
    const url = `https://example.org/pane/${pane}`;
    const wrapped = 'wrapped label '.repeat(20).trimEnd();
    const point = await writeTerminalLink(page, `\u001B]8;;${url}\u0007${wrapped}\u001B]8;;\u0007`, pane, true);
    await page.mouse.click(point.x, point.y, {button: 'right'});
    await waitForCondition(
      async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === url,
      5000,
      'Wrong split pane URL'
    );
    expect(await readSelection(page, pane)).toBe('unrelated');
    await app.evaluate(() => {
      process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy link text';
    });
    await page.mouse.click(point.x, point.y, {button: 'right'});
    await waitForCondition(
      async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === wrapped,
      5000,
      'Wrong wrapped label'
    );
    await app.evaluate(() => {
      process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
    });
  }
  expect(await openedUrls(app)).toHaveLength(5);
};

const assertInvalidAnchor = async (app: ElectronApplication, page: Page, location: string): Promise<void> => {
  await page.evaluate(() => {
    const invalid = document.createElement('a');
    invalid.id = 'e2e-invalid-anchor';
    invalid.href = 'file:///private';
    invalid.textContent = 'Invalid destination';
    invalid.style.cssText = 'position: fixed; top: 110px; left: 80px; z-index: 99999; background: white';
    document.body.append(invalid);
  });
  await page.locator('#e2e-invalid-anchor').click();
  expect(await openedUrls(app)).toEqual([destination]);
  expect(page.url()).toBe(location);
};

const showAnchorWithSettings = async (page: Page) => {
  await page.evaluate(
    ({url, text}) => {
      const anchor = document.createElement('a');
      anchor.id = 'e2e-external-anchor';
      anchor.href = url;
      anchor.textContent = text;
      anchor.style.cssText = 'position: fixed; top: 80px; left: 80px; z-index: 99999; background: white';
      document.body.append(anchor);
    },
    {url: destination, text: anchorLabel}
  );
  const preferences = process.platform === 'darwin' ? 'Meta+,' : 'Control+,';
  const search = page.locator('input[type="search"]');
  await waitForCondition(
    async () => {
      if (await search.isVisible()) return true;
      await page.keyboard.press(preferences);
      return false;
    },
    10_000,
    'Settings did not open'
  );
  return search;
};

const assertAnchorActions = async (
  app: ElectronApplication,
  page: Page,
  location: string,
  windows: number
): Promise<void> => {
  const search = await showAnchorWithSettings(page);
  const anchor = page.locator('#e2e-external-anchor');
  await anchor.click();
  await waitForOpenCount(app, 1);
  expect(await openedUrls(app)).toEqual([destination]);

  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
  });
  await anchor.click({button: 'right'});
  await waitForCondition(
    async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === destination,
    5000,
    'Copy URL did not write the destination'
  );
  expect(await app.evaluate(() => JSON.parse(process.env.VELOCETTY_E2E_LINK_LABELS ?? '[]'))).toEqual([
    'Open',
    'Copy URL',
    'Copy link text'
  ]);
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy link text';
  });
  await anchor.click({button: 'right'});
  await waitForCondition(
    async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === anchorLabel,
    5000,
    'Copy link text did not write the visible label'
  );
  if (process.platform === 'darwin') {
    await app.evaluate(() => {
      process.env.VELOCETTY_E2E_LINK_ACTION = '';
      process.env.VELOCETTY_E2E_LINK_LABELS = '';
    });
    await anchor.click({modifiers: ['Control']});
    await waitForCondition(
      async () => (await app.evaluate(() => process.env.VELOCETTY_E2E_LINK_LABELS ?? '')) !== '',
      5000,
      'macOS Control-click did not open the link menu'
    );
  }
  expect(await openedUrls(app)).toEqual([destination]);
  expect(app.windows()).toHaveLength(windows);
  expect(page.url()).toBe(location);
  await assertInvalidAnchor(app, page, location);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+w' : 'Control+Shift+w');
  await search.waitFor({state: 'hidden', timeout: 5000});
};

e2eTest(
  'renderer and terminal links open externally once and expose exact copy actions',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    let electron: ElectronApplication | null = null;
    try {
      const app = await _electron.launch({
        executablePath: electronBinary,
        args: launchArgs,
        env: {...environment.env, RUN_E2E: '1', ELECTRONMON_LOGLEVEL: 'error'}
      });
      electron = app;
      const page = await app.firstWindow();
      await waitForRendererReady(page, 25_000);
      await assertNavigationDrops(app);
      // Install after the deliberate drop probes. A leaked anchor click can feed
      // the terminal even though the drop handler leaves the page URL intact.
      const navigations = await app.evaluateHandle(({BrowserWindow}) => {
        const urls: string[] = [];
        for (const window of BrowserWindow.getAllWindows()) {
          window.webContents.on('will-navigate', (_event, url) => urls.push(url));
        }
        return urls;
      });
      await recordExternalActions(app);
      const location = page.url();
      const windows = app.windows().length;
      await assertAnchorActions(app, page, location, windows);
      await assertTerminalActions(app, page, windows);
      await checkWrappedMenu(app, page);
      await assertPaneTargets(app, page);
      const beforeKeyboard = await openedUrls(app);
      await page.locator('#e2e-external-anchor').press('Enter');
      await waitForOpenCount(app, beforeKeyboard.length + 1);
      expect(await openedUrls(app)).toEqual([...beforeKeyboard, destination]);
      expect(page.url()).toBe(location);
      expect(await navigations.jsonValue()).toEqual([]);

      // A link hit still belongs to the pane under the pointer.
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
      await page.locator('.term_wrapper .xterm-screen').nth(2).waitFor({state: 'visible', timeout: 10_000});
      const target = 'https://example.org/transfer';
      const point = await writeTerminalLink(page, target, 2);
      await app.evaluate(() => {
        process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
      });
      await page.mouse.click(point.x, point.y, {button: 'right'});
      await waitForCondition(
        async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === target,
        5000,
        'Expected the captured URL alongside pane actions'
      );
      const labels = await app.evaluate(() => JSON.parse(process.env.VELOCETTY_E2E_LINK_LABELS ?? '[]'));
      expect(labels).toEqual(['Send to', '', 'Open', 'Copy URL']);
    } finally {
      await electron?.close();
      await environment.cleanup();
    }
  },
  45_000
);
