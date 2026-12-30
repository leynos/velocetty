/** @file Checks that configured menu shortcuts survive sparse keymaps. */
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {beforeAll, beforeEach, expect, test} from 'bun:test';
import type {MenuItemConstructorOptions} from 'electron';

import {registerModuleMock} from '../testUtils/mock-module';

const keymaps: Record<string, string[]> = {};
const menuRequire = createRequire(new URL('../../app/menus/menu.ts', import.meta.url));

registerModuleMock(menuRequire.resolve('electron'), () => ({
  app: {name: 'Velocetty', getVersion: () => '1.0.0'},
  BrowserWindow: class {},
  clipboard: {},
  dialog: {},
  Menu: {},
  nativeImage: {},
  shell: {}
}));
registerModuleMock(fileURLToPath(new URL('../../app/config.ts', import.meta.url)), () => ({
  getConfig: () => ({profiles: [], updateChannel: 'stable'}),
  getPlugins: () => []
}));
registerModuleMock(fileURLToPath(new URL('../../app/config/paths.ts', import.meta.url)), () => ({icon: ''}));
registerModuleMock(fileURLToPath(new URL('../../app/plugins.ts', import.meta.url)), () => ({
  getDecoratedKeymaps: () => keymaps
}));
registerModuleMock(fileURLToPath(new URL('../../app/utils/renderer-utils.ts', import.meta.url)), () => ({
  getAggregatedInputSendToWriteLatencyMetrics: () => ({}),
  getAggregatedRendererRuntimeMetrics: () => ({}),
  getPtyBatchingThresholdMetrics: () => ({}),
  getRendererTypes: () => ({}),
  getRendererFallbackReasonCounts: () => ({}),
  getRendererWebGLContextCounts: () => ({})
}));

let createMenu: typeof import('../../app/menus/menu').createMenu;
beforeAll(async () => {
  ({createMenu} = await import('../../app/menus/menu'));
});
beforeEach(() => {
  for (const command of Object.keys(keymaps)) {
    delete keymaps[command];
  }
});

const menuItem = (menu: MenuItemConstructorOptions[], menuLabel: string, itemLabel: string) => {
  const parent = menu.find((item) => item.label === menuLabel);
  if (!parent || !Array.isArray(parent.submenu)) {
    throw new Error(`Expected ${menuLabel} submenu`);
  }
  const child = parent.submenu.find((item) => item.label === itemLabel);
  if (!child) {
    throw new Error(`Expected ${itemLabel} menu item`);
  }
  return child;
};

const assembledMenu = () =>
  createMenu(
    () => [],
    () => {}
  );

test('omits an accelerator when the command is missing from the keymap', () => {
  const menu = assembledMenu();
  expect(menuItem(menu, 'Edit', 'Search')).not.toHaveProperty('accelerator');
});

test('omits an accelerator when the command has an empty shortcut list', () => {
  keymaps['editor:search'] = [];
  const menu = assembledMenu();
  expect(menuItem(menu, 'Edit', 'Search')).not.toHaveProperty('accelerator');
});

test('keeps the first configured shortcut on the menu item', () => {
  keymaps['editor:search'] = ['CmdOrCtrl+F', 'Ctrl+F'];
  const menu = assembledMenu();
  expect(menuItem(menu, 'Edit', 'Search').accelerator).toBe('CmdOrCtrl+F');
});
