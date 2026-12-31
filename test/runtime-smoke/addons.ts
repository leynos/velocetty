/**
 * @file Exercise the scoped add-ons in the application renderer under its normal CSP.
 * React fibre gives the test access to the mounted terminal and its fit and search
 * add-ons without exposing a production hook. xterm has no public list of loaded
 * add-ons, so the private registry checks ligature registration and locates the
 * image add-on for its public storageUsage counter. Link detection uses a real
 * hover without opening a URL. Run with bun run test:e2e:runtime-smoke on Linux.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import type {Terminal} from '@xterm/xterm';
import {_electron, type Page} from 'playwright';
import {waitForFit} from '../replay/pty-fit';
import {liveContexts} from '../replay/contexts';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';

type Mounted = {
  term: Terminal & {
    _addonManager: {_addons: {instance: unknown}[]};
  };
  fitAddon: import('@xterm/addon-fit').FitAddon;
  searchAddon: {findNext(text: string): boolean};
  ligaturesAddon: unknown;
};
type Fiber = {stateNode?: Mounted; return?: Fiber};

function findTerminal(wrapper: Element) {
  const descriptors = Object.getOwnPropertyDescriptors(wrapper);
  const key = Object.keys(descriptors).find((name) => name.startsWith('__reactFiber$'));
  if (!key) throw new Error('Missing React fibre');
  // SAFETY: Test-only inspection of the mounted component, bounded to the wrapper ancestors.
  let node = descriptors[key].value as Fiber | undefined;
  for (let depth = 0; node && depth < 80; depth += 1) {
    if (node.stateNode?.term) return node.stateNode;
    node = node.return;
  }
  throw new Error('Missing terminal');
}
/** xterm 5.5 exposes no public loaded-add-on list; keep that private dependency here. */
function inspectRegisteredAddons({term, ligaturesAddon}: Mounted) {
  const addons = term._addonManager._addons.map(({instance}) => instance);
  const image = addons.find(
    (addon): addon is {storageUsage: number} => typeof addon === 'object' && addon !== null && 'storageUsage' in addon
  );
  return {
    hasLigatureRegistration: !!ligaturesAddon && addons.includes(ligaturesAddon),
    imageStorage: image?.storageUsage
  };
}

function fitTerminalAndObserve({term, fitAddon}: Mounted) {
  const expected = fitAddon.proposeDimensions();
  if (!expected) throw new Error('Missing pane geometry');
  // The mounted terminal may already fit. Disturb both axes before exercising the add-on.
  term.resize(expected.cols - 1, expected.rows - 1);
  const disturbed = {cols: term.cols, rows: term.rows};
  fitAddon.fit();
  return {unicodeVersion: term.unicode.activeVersion, fitted: {cols: term.cols, rows: term.rows}, disturbed, expected};
}

function assertFittedTerminal(
  {unicodeVersion, fitted, disturbed, expected}: ReturnType<typeof fitTerminalAndObserve>,
  {hasLigatureRegistration}: ReturnType<typeof inspectRegisteredAddons>
) {
  assert.ok(hasLigatureRegistration, 'Missing ligature registration');
  assert.equal(unicodeVersion, '11');
  assert.ok(expected.cols >= 20);
  assert.notEqual(disturbed.cols, expected.cols);
  assert.notEqual(disturbed.rows, expected.rows);
  assert.deepEqual(fitted, expected);
}

async function writeLinkAndSelectExample({term, searchAddon}: Mounted) {
  await new Promise<void>((resolve) => term.write('\x1Bchttps://example.org\r\nplain text =>', resolve));
  const isFound = searchAddon.findNext('example');
  return {isFound, selection: term.getSelection(), cols: term.cols, rows: term.rows};
}

function assertSearchSelection({isFound, selection}: Awaited<ReturnType<typeof writeLinkAndSelectExample>>) {
  if (!isFound || selection !== 'example') throw new Error('Search mismatch');
}

async function checkLinks(page: Page, {cols, rows}: {cols: number; rows: number}) {
  const screen = page.locator('.xterm-screen').first();
  const bounds = await screen.boundingBox();
  if (!bounds) throw new Error('Missing terminal screen');
  const x = (bounds.width / cols) * 2.5;
  const height = bounds.height / rows;
  const pointer = page.locator('.xterm-screen.xterm-cursor-pointer');
  await screen.hover({position: {x, y: height * 0.5}});
  await pointer.waitFor({state: 'attached', timeout: 5000});
  await screen.hover({position: {x, y: height * 1.5}});
  await pointer.waitFor({state: 'detached', timeout: 5000});
}
async function writeSixelAndObserveGeometry({term}: Mounted) {
  await new Promise<void>((resolve) => term.write('\x1BPq#0;2;100;0;0#0!10~\x1B\\', resolve));
  return {cols: term.cols, rows: term.rows};
}

function assertSixelStorage({before, storage}: {before: number | undefined; storage: number | undefined}) {
  if (before === undefined || storage === undefined) throw new Error('Missing image handler');
  if (!(storage > before)) throw new Error('Sixel not retained');
}
async function runSmoke(profile: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>) {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc'],
        disableLigatures: false,
        webGLRenderer: true,
        backgroundColor: 'rgba(0,0,0,0.6)'
      },
      plugins: [],
      localPlugins: []
    })
  });
  const app = await _electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron'),
    args: ['--no-sandbox', 'dist/app/e2e-entry.mjs'],
    env: {...profile.env, RUN_E2E: '1'}
  });
  try {
    const page = await app.firstWindow();
    await waitForRendererReady(page, 45_000);
    await waitForFit(page, 500);
    const mounted = await page.locator('.term_wrapper').first().evaluateHandle(findTerminal);
    const fitted = await mounted.evaluate(fitTerminalAndObserve);
    const registered = await mounted.evaluate(inspectRegisteredAddons);
    assertFittedTerminal(fitted, registered);
    await page.locator('.xterm-rows').first().waitFor({state: 'visible'});
    if ((await liveContexts(page)) !== 0) throw new Error('Transparent terminal retained a live WebGL context');
    const search = await mounted.evaluate(writeLinkAndSelectExample);
    assertSearchSelection(search);
    const geometry = {cols: search.cols, rows: search.rows};
    await checkLinks(page, geometry);
    const beforeAddons = await mounted.evaluate(inspectRegisteredAddons);
    const before = beforeAddons.imageStorage;
    const sixel = await mounted.evaluate(writeSixelAndObserveGeometry);
    const afterAddons = await mounted.evaluate(inspectRegisteredAddons);
    const storage = afterAddons.imageStorage;
    assertSixelStorage({before, storage});
    console.log({...sixel, storage});
  } finally {
    await app.close();
  }
}

const profile = await createIsolatedE2EEnvironment();
try {
  await runSmoke(profile);
} finally {
  await profile.cleanup();
}
