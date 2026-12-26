/** @file Exercises link activation and context actions through Electron. */
import {createRequire} from 'node:module';
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';
import type {Terminal} from 'xterm';
import {isString} from '@shared/types/guards';
import {createIsolatedE2EEnvironment, waitForRendererReady} from './electron-e2e-helpers';
import {waitForCondition} from './terminal-restore-probe';

const e2eTest = process.env.RUN_E2E === '1' ? test : test.skip;
const destination = 'https://example.org/a%2Fb?q=One#L42';
const label = 'Build log ✓';
const electronBinary: unknown = createRequire(import.meta.url)('electron');
if (!isString(electronBinary)) throw new Error('Expected installed Electron binary');
const launchArgs =
  process.platform === 'linux'
    ? ['--no-sandbox', '--disable-setuid-sandbox', 'dist/app/e2e-entry.mjs']
    : ['dist/app/e2e-entry.mjs'];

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
const writeTerminalLink = (page: Page, output: string): Promise<{x: number; y: number}> =>
  page.evaluate(async (text) => {
    type Fiber = {stateNode?: {term?: Terminal}; return?: Fiber};
    type Core = {
      screenElement: HTMLElement;
      _renderService: {dimensions: {css: {cell: {width: number; height: number}}}};
    };
    const wrapper = document.querySelector('.term_wrapper');
    if (!wrapper) throw new Error('Missing terminal wrapper');
    const key = Object.getOwnPropertyNames(wrapper).find((name) => name.startsWith('__reactFiber$')) ?? '';
    // SAFETY: React's fibre chain is traversed only until an xterm instance is found.
    let fiber = Object.getOwnPropertyDescriptor(wrapper, key)?.value as Fiber | undefined;
    const terminalChain: Fiber[] = [];
    while (fiber) {
      terminalChain.push(fiber);
      fiber = fiber.return;
    }
    const terminal = terminalChain.map((node) => node.stateNode?.term).find((candidate) => candidate !== undefined);
    if (!terminal) throw new Error('Missing mounted xterm instance');
    await new Promise<void>((resolve) => terminal.write(`\r\n${text}`, resolve));
    // SAFETY: xterm 5.3.0 owns the same core used by the version-checked hit adapter.
    const core = (terminal as Terminal & {_core: Core})._core;
    const rect = core.screenElement.getBoundingClientRect();
    const cell = core._renderService.dimensions.css.cell;
    return {x: rect.left + cell.width * 1.5, y: rect.top + (terminal.buffer.active.cursorY + 0.5) * cell.height};
  }, output);

const assertTerminalActions = async (app: ElectronApplication, page: Page, windows: number): Promise<void> => {
  await app.evaluate(() => {
    process.env.VELOCETTY_E2E_LINK_ACTION = 'Copy URL';
  });
  const plainPointer = await writeTerminalLink(page, destination);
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

const assertAnchorActions = async (
  app: ElectronApplication,
  page: Page,
  location: string,
  windows: number
): Promise<void> => {
  await page.evaluate(
    ({url, text}) => {
      const anchor = document.createElement('a');
      anchor.id = 'e2e-external-anchor';
      anchor.href = url;
      anchor.textContent = text;
      anchor.style.cssText = 'position: fixed; top: 80px; left: 80px; z-index: 99999; background: white';
      document.body.append(anchor);
    },
    {url: destination, text: label}
  );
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
    async () => (await app.evaluate(({clipboard}) => clipboard.readText())) === label,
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
      await recordExternalActions(app);
      const location = page.url();
      const windows = app.windows().length;
      await assertAnchorActions(app, page, location, windows);
      await assertTerminalActions(app, page, windows);
    } finally {
      await electron?.close();
      await environment.cleanup();
    }
  },
  45_000
);
