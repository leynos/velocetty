/** @file Smoke-test the scoped add-ons in the application renderer under its normal CSP. */
import path from 'node:path';
import type {ILinkProvider, Terminal} from '@xterm/xterm';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';

type Mounted = {
  term: Terminal & {
    _addonManager: {_addons: {instance: unknown}[]};
    _core: {_linkProviderService: {linkProviders: ILinkProvider[]}};
  };
  fitAddon: {fit(): void};
  searchAddon: {findNext(text: string): boolean};
  ligaturesAddon: unknown;
};
type Fiber = {stateNode?: Mounted; return?: Fiber};

function findWrapper() {
  const wrapper = document.querySelector('.term_wrapper');
  if (!wrapper) throw new Error('Missing wrapper');
  const key = Object.getOwnPropertyNames(wrapper).find((name) => name.startsWith('__reactFiber$'));
  if (!key) throw new Error('Missing React fibre');
  return {wrapper, key};
}
function findTerminal({wrapper, key}: {wrapper: Element; key: string}) {
  // SAFETY: Test-only inspection of the mounted component, bounded to the wrapper ancestors.
  let node = Object.getOwnPropertyDescriptor(wrapper, key)?.value as Fiber | undefined;
  for (let depth = 0; node && depth < 80; depth += 1) {
    if (node.stateNode?.term) return node.stateNode;
    node = node.return;
  }
  throw new Error('Missing terminal');
}
function fit({term, fitAddon, ligaturesAddon}: Mounted) {
  const addons = term._addonManager._addons.map(({instance}) => instance);
  if (!ligaturesAddon || !addons.includes(ligaturesAddon)) throw new Error('Missing ligature registration');
  fitAddon.fit();
  if (term.unicode.activeVersion !== '11' || term.cols < 20) throw new Error('Unicode or fit mismatch');
}
async function search({term, searchAddon}: Mounted) {
  const url = 'https://example.org';
  await new Promise<void>((resolve) => term.write('\x1Bc' + url + ' =>', resolve));
  if (!searchAddon.findNext('example') || term.getSelection() !== 'example') throw new Error('Search mismatch');
  return url;
}
async function checkLinks({term}: Mounted, url: string) {
  const links = await Promise.all(
    term._core._linkProviderService.linkProviders.map(
      (provider) =>
        new Promise<boolean>((resolve) =>
          provider.provideLinks(1, (values) => resolve(values?.some((link) => link.text === url) ?? false))
        )
    )
  );
  if (!links.includes(true)) throw new Error('Link missing');
}
async function imageUsage({term}: Mounted) {
  const addons = term._addonManager._addons.map(({instance}) => instance);
  const image = addons.find(
    (addon): addon is {storageUsage: number} => typeof addon === 'object' && addon !== null && 'storageUsage' in addon
  );
  if (!image) throw new Error('Missing image handler');
  const before = image.storageUsage;
  await new Promise<void>((resolve) => term.write('\x1BPq#0;2;100;0;0#0!10~\x1B\\', resolve));
  if (!(image.storageUsage > before)) throw new Error('Sixel not retained');
  return {cols: term.cols, rows: term.rows, storage: image.storageUsage};
}
const profile = await createIsolatedE2EEnvironment();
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
  await page.waitForTimeout(1500);
  const wrapper = await page.evaluateHandle(findWrapper);
  const mounted = await wrapper.evaluateHandle(findTerminal);
  await mounted.evaluate(fit);
  await page.locator('.xterm-rows').first().waitFor({state: 'attached'});
  const url = await mounted.evaluate(search);
  await mounted.evaluate(checkLinks, url);
  console.log(await mounted.evaluate(imageUsage));
} finally {
  await app.close();
  await profile.cleanup();
}
