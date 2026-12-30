/** @file Check the real terminal document and its sandboxed preload. */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
const launchTest = process.env.RUN_E2E === '1' ? test : test.skip;

async function installDecorator(
  profile: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>,
  coldPaths: string[]
) {
  const name = 'isolated-fixture';
  const configDir = path.join(profile.velocettyConfigDir, 'plugins', 'local', name);
  await Promise.all([
    profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({config: {autoUpdatePlugins: false}, plugins: [], localPlugins: [name]})
    }),
    profile.seedFile({
      configDir,
      fileName: 'package.json',
      contents: JSON.stringify({name, version: '1.0.0', main: 'index.js'})
    }),
    profile.seedFile({
      configDir,
      fileName: 'index.js',
      contents: `const {app, BrowserWindow} = require('electron');
      if (BrowserWindow.getAllWindows().length === 0) {
        for (const file of ${JSON.stringify(coldPaths)}) {
          app.emit('open-file', {preventDefault() {}}, file);
        }
      }
      exports.decorateConfig = config => config;
      exports.decorateSessionClass = Session => class RecordingSession extends Session {
        constructor(options) {
          super(options);
          this.fixtureDirectory = options.cwd;
        }
      };`
    }),
    profile.seedFile({
      configDir,
      fileName: 'renderer.mjs',
      // Resolve the import only after preload has already received the main init.
      contents: `await new Promise(resolve => globalThis.velocetty.onReady(() => resolve()));
        const root = document.documentElement;
        const opens = [];
        const sessions = new Set();
        globalThis.velocetty.onMessage(({ch, data}) => {
          if (ch === 'session add') {
            sessions.add(data.uid);
            root.dataset.directorySessions = String(sessions.size);
          }
          if (ch === 'open file') {
            opens.push(data.path);
            root.dataset.deliveredOpens = JSON.stringify(opens);
          }
        });
        await new Promise(resolve => {
          window.addEventListener('resume-decorator', resolve, {once: true});
          root.dataset.waitingForOpens = 'ready';
        });
        export default {
          decorateTab(Tab,{React}) {
            return class BridgeTab extends React.Component {
              render() {
                return React.createElement(Tab,{...this.props,text:'Bridge tab'});
              }
            };
          },
          onRendererWindow(win){win.document.documentElement.dataset.bridgeDecorator='ready';}}`
    })
  ]);
}

async function sendDuringImport(app: ElectronApplication, page: Page, paths: string[]) {
  await page.locator('html[data-waiting-for-opens="ready"]').waitFor({state: 'attached', timeout: 15_000});
  await app.evaluate(({app}, files) => {
    for (const file of files) {
      // SAFETY: this synthetic OS notification only exercises the preventDefault acknowledgement.
      const event = {preventDefault() {}} as Electron.Event;
      app.emit('open-file', event, file);
    }
  }, paths);
  expect(await page.locator('html').getAttribute('data-delivered-opens')).toBeNull();
  await page.evaluate(() => {
    globalThis.dispatchEvent(new Event('resume-decorator'));
  });
}

async function expectDirectorySessions(app: ElectronApplication, page: Page, paths: string[], sessionCount: number) {
  // Cold opens replace the default session. Later opens join the same queue.
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.directorySessions === String(expected),
    sessionCount,
    {
      timeout: 15_000
    }
  );
  const window = await app.browserWindow(page);
  const directories = await window.evaluate((win) => {
    const live: {fixtureDirectory?: string; pty?: {pid: number}}[] = [...win.sessions.values()];
    return live.flatMap((session) => (session.pty && session.pty.pid > 0 ? [session.fixtureDirectory] : []));
  });
  expect(directories).toHaveLength(sessionCount);
  expect(directories.filter((directory) => directory && paths.includes(directory)).toSorted()).toEqual(
    paths.toSorted()
  );
}

async function expectIsolatedPreferences(app: ElectronApplication, page: Page) {
  const win = await app.browserWindow(page);
  const preferences = await win.evaluate(({webContents}) => {
    // SAFETY: Electron's main-process inspection method is absent from its public types.
    const contents = webContents as Electron.WebContents & {getLastWebPreferences(): Electron.WebPreferences};
    const {nodeIntegration, contextIsolation, sandbox} = contents.getLastWebPreferences();
    return {nodeIntegration, contextIsolation, sandbox};
  });
  expect(preferences).toMatchObject({nodeIntegration: false, contextIsolation: true, sandbox: true});
}

async function expectIsolatedChild(app: ElectronApplication, page: Page) {
  const pending = app.waitForEvent('window', {timeout: 10_000});
  await page.evaluate(() => {
    window.open('about:blank', '_blank');
  });
  const child = await pending;
  try {
    await expectIsolatedPreferences(app, child);
    const leaked = await child.evaluate(() =>
      ['require', 'process', 'ipcRenderer', 'velocetty'].filter((key) => key in globalThis)
    );
    expect(leaked).toEqual([]);
  } finally {
    await child.close();
  }
}

async function expectRestrictedBridge(page: Page) {
  const methods = await page.evaluate(() => {
    const api = globalThis.velocetty ?? {};
    const fields = new Set(['commands', 'events', 'platform', 'debugOutput']);
    return Object.keys(api)
      .filter((key) => !fields.has(key))
      .toSorted();
  });
  expect(methods).toEqual([
    'inspectOpenPath',
    'onConfig',
    'onMessage',
    'onPlugins',
    'onReady',
    'openPermittedPath',
    'readBell',
    'readBootstrap',
    'zoomWindows'
  ]);
  expect(await page.evaluate(() => Object.keys(globalThis.velocetty ?? {}).toSorted())).toEqual(
    [...methods, 'commands', 'events', 'platform', 'debugOutput'].toSorted()
  );
}

for (const coldCount of [0, 2]) {
  launchTest(
    `start an isolated terminal with ${coldCount} cold opens and two during import`,
    async () => {
      const profile = await createIsolatedE2EEnvironment();
      try {
        const paths = ['cold one', 'cold two', 'during one', 'during two']
          .slice(2 - coldCount)
          .map((name) => path.join(profile.tempHome, name));
        const duringImport = paths.slice(coldCount);
        await Promise.all(paths.map((directory) => mkdir(directory)));
        await installDecorator(profile, paths.slice(0, coldCount));
        const {pathToBinary, launchArgs} = resolveLaunchConfig();
        const app = await _electron.launch({
          executablePath: pathToBinary,
          args: [...launchArgs],
          env: {...profile.env, RUN_E2E: '1'}
        });
        try {
          const page = await app.firstWindow({timeout: 60_000});
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.name));
          await sendDuringImport(app, page, duringImport);
          await waitForRendererReady(page, 45_000);
          await page.waitForFunction(
            (expected) => document.documentElement.dataset.deliveredOpens === expected,
            JSON.stringify(paths),
            {timeout: 15_000}
          );
          expect(
            await page.evaluate(() => ['require', 'process', 'ipcRenderer'].filter((key) => key in globalThis))
          ).toEqual([]);
          await expectDirectorySessions(app, page, paths, duringImport.length + Math.max(1, coldCount));
          await expectIsolatedPreferences(app, page);
          await expectRestrictedBridge(page);
          await page.locator('html[data-bridge-decorator="ready"]').waitFor({state: 'attached', timeout: 10_000});
          await page.locator('.xterm').first().waitFor({state: 'visible'});
          expect(
            await page.evaluate(() =>
              ['send', 'sendSync', 'invoke', 'ipcRenderer'].filter((key) => key in (globalThis.velocetty ?? {}))
            )
          ).toEqual([]);
          await page.getByTitle('Bridge tab', {exact: true}).first().waitFor({state: 'visible', timeout: 10_000});
          await expectIsolatedChild(app, page);
          expect(errors).toEqual([]);
        } finally {
          await app.close();
        }
      } finally {
        await profile.cleanup();
      }
    },
    120_000
  );
}
