/**
 * @file Check xterm 6 arrow bytes after Velocetty's synchronous shortcut decision.
 * The recording binder models prior admission, not native menu accelerator routing.
 */
import {expect, test} from 'bun:test';
import {Terminal} from '@xterm/xterm';
import linux from '../../app/keymaps/linux.json';
import windows from '../../app/keymaps/win32.json';
import darwin from '../../app/keymaps/darwin.json';
import {createKeybindingBinder, type MousetrapLike} from '../../lib/command-dispatch/inbound/keybinding';
import {withTermTestHarness} from '../testUtils/term-harness';

// Save the package constructor before the component harness stubs heavy add-ons and xterm.
const InstalledTerminal = Terminal;
const arrows = [
  ['left', 37, 'D'],
  ['up', 38, 'A'],
  ['right', 39, 'C'],
  ['down', 40, 'B']
] as const;
type Arrow = (typeof arrows)[number];

function shortcuts(keymap: Record<string, string | string[]>) {
  return Object.fromEntries(
    Object.entries(keymap).flatMap(([command, keys]) => [keys].flat().map((key) => [key, command] as const))
  );
}

function keydown([direction, keyCode]: Arrow, ctrlKey: boolean) {
  const key = `Arrow${direction.charAt(0).toUpperCase()}${direction.slice(1)}`;
  const event = new globalThis.window.KeyboardEvent('keydown', {
    key,
    code: key,
    altKey: true,
    ctrlKey,
    bubbles: true,
    cancelable: true
  });
  // Happy DOM does not derive the legacy keyCode that xterm reads for arrows.
  Object.defineProperty(event, 'keyCode', {value: keyCode});
  return event;
}

async function bindings(keys: Record<string, string>, admitted: boolean) {
  const handlers = new Map<string, Parameters<MousetrapLike['bind']>[1]>();
  const invoked: string[] = [];
  const binder = createKeybindingBinder({
    dispatcher: {
      check: () => ({admitted}),
      invoke: async ({id}) => {
        invoked.push(id);
        return {status: 'ok'};
      }
    },
    keymap: {getRegisteredKeys: async () => keys},
    getMousetrap: () => ({reset: () => handlers.clear(), bind: (shortcut, handler) => handlers.set(shortcut, handler)}),
    logger: {debug() {}, warn() {}},
    onSnapshot() {}
  });
  await binder.reload();
  return {handlers, invoked};
}

test('shipped maps reserve macOS Option+Left and Option+Right for word navigation', () => {
  const mac = shortcuts(darwin);
  expect(mac['alt+left']).toBe('editor:movePreviousWord');
  expect(mac['alt+right']).toBe('editor:moveNextWord');
  expect(mac['alt+up']).toBeUndefined();
  expect(mac['alt+down']).toBeUndefined();
  for (const map of [shortcuts(linux), shortcuts(windows)]) {
    for (const [direction] of arrows) expect(map[`alt+${direction}`]).toBeUndefined();
  }
});

function unclaimedArrows(textarea: HTMLTextAreaElement, sent: string[]) {
  for (const arrow of arrows) {
    textarea.dispatchEvent(keydown(arrow, false));
    expect(sent.splice(0)).toEqual([`\x1B[1;3${arrow[2]}`]);
  }
}

const bindingsToCheck = [
  {map: linux, ctrl: true, prefix: 'ctrl+alt+', modifier: 7, commands: ['tab:prev', 'tab:next']},
  {map: darwin, ctrl: false, prefix: 'alt+', modifier: 3, commands: ['editor:movePreviousWord', 'editor:moveNextWord']}
];

async function checkAdmission(textarea: HTMLTextAreaElement, sent: string[], admitted: boolean) {
  for (const {map, ctrl, prefix, modifier, commands} of bindingsToCheck) {
    const {handlers, invoked} = await bindings(shortcuts(map), admitted);
    for (const arrow of [arrows[0], arrows[2]]) {
      const event = keydown(arrow, ctrl);
      const handler = handlers.get(prefix + arrow[0]);
      if (!handler) throw new Error(`Missing shortcut for ${prefix}${arrow[0]}`);
      handler(event);
      textarea.dispatchEvent(event);
      expect(sent.splice(0)).toEqual(admitted ? [] : [`\x1B[1;${modifier}${arrow[2]}`]);
    }
    expect(invoked).toEqual(admitted ? commands : []);
  }
}

test('unclaimed arrows emit the Alt modifier while admitted shortcuts do not reach the PTY', () =>
  withTermTestHarness(async ({createTermInstance}) => {
    const pane = createTermInstance('alt-arrows');
    const terminal = new InstalledTerminal({cols: 20, rows: 4});
    const host = document.createElement('div');
    document.body.append(host);
    const sent: string[] = [];
    try {
      terminal.open(host);
      terminal.attachCustomKeyEventHandler(pane.keyboardHandler);
      terminal.onData((data) => sent.push(data));
      const textarea = terminal.textarea;
      if (!textarea) throw new Error('Missing xterm input');
      unclaimedArrows(textarea, sent);
      // DEC application cursor mode changes plain arrows, but Alt retains the modifier parameter.
      await new Promise<void>((done) => terminal.write('\x1B[?1h', done));
      expect(terminal.modes.applicationCursorKeysMode).toBe(true);
      unclaimedArrows(textarea, sent);
      await checkAdmission(textarea, sent, true);
      await checkAdmission(textarea, sent, false);
    } finally {
      terminal.dispose();
      host.remove();
    }
  }));
