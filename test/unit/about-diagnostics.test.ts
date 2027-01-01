/** @file Checks the diagnostics delivered by the platform's About menu item. */
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {afterAll, expect, mock, test} from 'bun:test';
import type {MessageBoxOptions} from 'electron';

import {registerModuleMock} from '../testUtils/mock-module';

const showMessageBox = mock(async (_options: MessageBoxOptions) => ({response: 0}));
const appRequire = createRequire(new URL('../../app/menus/menu.ts', import.meta.url));
registerModuleMock(realpathSync(appRequire.resolve('electron')), () => ({
  app: {name: 'Velocetty', getVersion: () => '1.0.0'},
  dialog: {showMessageBox},
  BrowserWindow: {},
  Menu: {},
  shell: {},
  clipboard: {},
  nativeImage: {createFromPath: () => null}
}));
registerModuleMock('../../app/config', () => ({getConfig: () => ({profiles: []}), getPlugins: () => []}));
registerModuleMock('../../app/config/paths', () => ({icon: 'test-icon'}));
registerModuleMock('../../app/plugins', () => ({getDecoratedKeymaps: () => ({})}));
afterAll(() => mock.restore());

test('About shows the PTY thresholds without claiming independent parity', async () => {
  const {createMenu} = await import('../../app/menus/menu');
  const menu = createMenu(
    () => [],
    () => {}
  );
  const about = menu
    .flatMap(({submenu}) => (Array.isArray(submenu) ? submenu : []))
    .find((item) => item.label?.startsWith('About '));
  if (!about?.click) throw new Error('Missing About menu action');

  // The About callback consumes no native window or keyboard event.
  Reflect.apply(about.click, about, []);
  expect(showMessageBox).toHaveBeenCalledTimes(1);
  const detail = showMessageBox.mock.calls[0]?.[0].detail;
  expect(detail).toContain('PTY batching thresholds: 16ms / 200KB (204800 bytes)');
  expect(detail).not.toMatch(/parity/i);
});
