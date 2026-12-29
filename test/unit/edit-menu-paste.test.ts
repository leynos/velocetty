/** @file Keep Paste available while Windows owns its standard shortcut. */
import {expect, test} from 'bun:test';
import {pasteMenuItem} from '../../app/menus/menus/paste-menu-item';
test('Windows standard paste avoids a second system accelerator', () => {
  expect(pasteMenuItem('ctrl+shift+v', 'win32')).toMatchObject({
    role: 'paste',
    accelerator: 'ctrl+shift+v',
    registerAccelerator: false
  });
});
test('remapped Windows paste retains its system accelerator', () => {
  expect(pasteMenuItem('ctrl+alt+v', 'win32')).toMatchObject({
    role: 'paste',
    accelerator: 'ctrl+alt+v',
    registerAccelerator: true
  });
});
test('other platforms retain the system accelerator', () => {
  expect(pasteMenuItem('ctrl+shift+v', 'linux').registerAccelerator).toBe(true);
  expect(pasteMenuItem('command+v', 'darwin').registerAccelerator).toBe(true);
});
