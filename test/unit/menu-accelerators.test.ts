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
  getConfig: () => ({profiles: [{name: 'Work'}], updateChannel: 'stable'}),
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

function menuItem(menu: MenuItemConstructorOptions[], path: readonly string[]): MenuItemConstructorOptions {
  const [label, ...rest] = path;
  const item = menu.find((option) => (option.label ?? option.role) === label);
  if (!item) throw new Error(`Expected menu item ${path.join(' > ')}`);
  if (rest.length === 0) return item;
  if (!Array.isArray(item.submenu)) throw new Error(`Expected ${label} submenu`);
  return menuItem(item.submenu, rest);
}

const isMac = process.platform === 'darwin';
const file = isMac ? 'Shell' : 'File';
const bindings = [
  ['tab:new', file, 'New Tab'],
  ['window:new', file, 'New Window'],
  ['pane:splitDown', file, 'Split Down'],
  ['pane:splitRight', file, 'Split Right'],
  ['tab:new:Work', file, 'Work', 'New Tab'],
  ['window:new:Work', file, 'Work', 'New Window'],
  ['pane:splitDown:Work', file, 'Work', 'Split Down'],
  ['pane:splitRight:Work', file, 'Work', 'Split Right'],
  ['pane:close', file, 'Close'],
  ['window:close', file, isMac ? 'Close Window' : 'Quit'],
  ['editor:undo', 'Edit', 'Undo'],
  ['editor:redo', 'Edit', 'Redo'],
  ['editor:cut', 'Edit', 'Cut'],
  ['editor:copy', 'Edit', 'copy'],
  ['editor:paste', 'Edit', 'paste'],
  ['editor:selectAll', 'Edit', 'Select All'],
  ['editor:movePreviousWord', 'Edit', 'Move to...', 'Previous word'],
  ['editor:moveNextWord', 'Edit', 'Move to...', 'Next word'],
  ['editor:moveBeginningLine', 'Edit', 'Move to...', 'Line beginning'],
  ['editor:moveEndLine', 'Edit', 'Move to...', 'Line end'],
  ['editor:deletePreviousWord', 'Edit', 'Delete...', 'Previous word'],
  ['editor:deleteNextWord', 'Edit', 'Delete...', 'Next word'],
  ['editor:deleteBeginningLine', 'Edit', 'Delete...', 'Line beginning'],
  ['editor:deleteEndLine', 'Edit', 'Delete...', 'Line end'],
  ['editor:clearBuffer', 'Edit', 'Clear Buffer'],
  ['editor:search', 'Edit', 'Search'],
  ['window:preferences', isMac ? 'Velocetty' : 'Edit', 'Preferences...'],
  ['window:reload', 'View', 'Reload'],
  ['window:reloadFull', 'View', 'Full Reload'],
  ['window:devtools', 'View', 'Developer Tools'],
  ['zoom:reset', 'View', 'Reset Zoom Level'],
  ['zoom:in', 'View', 'Zoom In'],
  ['zoom:out', 'View', 'Zoom Out'],
  ['plugins:update', 'Tools', 'Update plugins'],
  ['window:minimize', 'window', 'minimize'],
  ['window:zoom', 'window', 'zoom'],
  ['tab:prev', 'window', 'Select Tab', 'Previous'],
  ['tab:next', 'window', 'Select Tab', 'Next'],
  ...Array.from({length: 8}, (_, index) => {
    const tab = String(index + 1);
    return [`tab:jump:${tab}`, 'window', 'Select Tab', tab] as const;
  }),
  ['tab:jump:last', 'window', 'Select Tab', 'Last'],
  ['pane:prev', 'window', 'Select Pane', 'Previous'],
  ['pane:next', 'window', 'Select Pane', 'Next'],
  ['window:toggleFullScreen', 'window', 'togglefullscreen']
] as const;

const assembledMenu = () =>
  createMenu(
    () => [],
    () => {}
  );

for (const [command, ...path] of bindings) {
  test(`${command} omits missing or empty bindings and retains the first shortcut`, () => {
    expect(menuItem(assembledMenu(), path)).not.toHaveProperty('accelerator');
    keymaps[command] = [];
    expect(menuItem(assembledMenu(), path)).not.toHaveProperty('accelerator');
    keymaps[command] = ['CmdOrCtrl+F', 'Ctrl+F'];
    expect(menuItem(assembledMenu(), path).accelerator).toBe('CmdOrCtrl+F');
  });
}
