/** @file Keep Paste available while the window owns its standard shortcut. */
import {expect, test} from 'bun:test';
import {pasteMenuItem, windowsPasteHandler} from '../../app/menus/menus/paste-menu-item';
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

const chord = {
  type: 'keyDown',
  key: 'V',
  control: true,
  shift: true,
  alt: false,
  meta: false,
  isComposing: false,
  isAutoRepeat: false
};
test('a Windows press cancels both defaults before pasting once, even across repeats', () => {
  const calls: string[] = [];
  const event = {preventDefault: () => calls.push('cancel')};
  let item = {...pasteMenuItem('ctrl+shift+v', 'win32'), enabled: true};
  const handle = windowsPasteHandler(
    () => item,
    () => calls.push('paste')
  );
  handle(event, chord);
  handle(event, {...chord, isAutoRepeat: true});
  handle(event, {...chord, type: 'keyUp'});
  expect(calls).toEqual(['cancel', 'paste', 'cancel']);
  handle(event, chord);
  item = {...pasteMenuItem('ctrl+alt+v', 'win32'), enabled: true};
  handle(event, chord);
  expect(calls).toEqual(['cancel', 'paste', 'cancel', 'cancel', 'paste']);
});
const unexpected = () => {
  throw new Error('unrelated input handled as paste');
};
test('Windows paste leaves other keys and composition alone', () => {
  const handle = windowsPasteHandler(unexpected, unexpected);
  for (const change of [{control: false}, {shift: false}, {alt: true}, {meta: true}, {isComposing: true}, {key: 'x'}]) {
    handle({preventDefault: unexpected}, {...chord, ...change});
  }
});

for (const accelerator of [
  'v+ctrl+shift',
  ' Ctrl + V + Shift ',
  'Shift+Ctrl+V',
  'Control+Shift+v',
  'CmdOrCtrl+Shift+V',
  'Shift+CommandOrControl+V'
]) {
  test(`Windows resolves ${accelerator} to one paste handler`, () => {
    const item = {...pasteMenuItem(accelerator, 'win32'), enabled: true};
    expect(item.registerAccelerator).toBe(false);
    const actions: string[] = [];
    const handle = windowsPasteHandler(
      () => item,
      () => actions.push('paste')
    );
    handle({preventDefault: () => actions.push('cancel')}, chord);
    expect(actions).toEqual(['cancel', 'paste']);
  });
}
