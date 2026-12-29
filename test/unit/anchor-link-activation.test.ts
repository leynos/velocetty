/** @file Checks settings-visible links, menu gestures and listener lifetime. */
import {afterEach, beforeEach, expect, spyOn, test} from 'bun:test';
import {asCommandId} from '@shared/types/commands';
import type {LinkMenuCommand, LinkTarget} from '@shared/types/links';
import {isSettingsSurfaceGated} from '../../lib/settings/surface-command-gate';
import {bindAnchorLinks} from '../../lib/utils/anchor-link-activation';
import {setupHappyDom} from '../testUtils/happy-dom';

let cleanup: () => void;
beforeEach(async () => {
  cleanup = await setupHappyDom();
});
afterEach(() => cleanup());

function fixture() {
  const anchor = document.createElement('a');
  anchor.href = 'https://example.org/private';
  anchor.textContent = 'hidden';
  Object.defineProperty(anchor, 'innerText', {value: ''});
  document.body.append(anchor);
  const invoked: LinkMenuCommand[] = [];
  const menus: LinkTarget[] = [];
  let notifications = 0;
  let menuCommand: ((command: LinkMenuCommand) => void) | undefined;
  const dispose = bindAnchorLinks({
    document,
    isMac: true,
    subscribe: (handle) => {
      menuCommand = handle;
      return () => {
        menuCommand = undefined;
      };
    },
    invoke: async (command) => {
      invoked.push(command);
      return {
        status: 'error',
        error: {code: 'COMMAND_EXECUTION_FAILED', commandId: asCommandId(command.id), message: 'private'}
      };
    },
    notify: () => {
      notifications++;
    },
    menu: (target) => menus.push(target)
  });
  return {
    anchor,
    dispose,
    invoked,
    menus,
    notifications: () => notifications,
    send: (command: LinkMenuCommand) => menuCommand?.(command)
  };
}

test('settings keeps visible anchor actions available without enabling terminal paste', () => {
  for (const id of ['link.open', 'link.copyText', 'link.copyUrl']) expect(isSettingsSurfaceGated(id)).toBe(false);
  expect(isSettingsSurfaceGated('editor:paste')).toBe(true);
});

test('Control-click and hidden labels do not activate or expose hidden text', () => {
  const {anchor, invoked, menus, dispose} = fixture();
  anchor.dispatchEvent(new globalThis.window.MouseEvent('click', {ctrlKey: true, bubbles: true}));
  anchor.dispatchEvent(new globalThis.window.MouseEvent('contextmenu', {bubbles: true}));
  expect(menus).toEqual([{kind: 'anchor', url: anchor.href, text: ''}]);
  document.body.click();
  anchor.href = 'file:///private';
  anchor.click();
  expect(invoked).toEqual([]);
  dispose();
});

test('click and menu errors use a private diagnostic and listeners stop on unmount', async () => {
  const {anchor, invoked, send, dispose, notifications} = fixture();
  const log = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    anchor.click();
    const copy = {id: 'link.copyText', args: {text: 'hidden'}} as const;
    send(copy);
    await Promise.resolve();
    expect(notifications()).toBe(2);
    expect(log.mock.calls).toEqual([
      ['link-command', 'link.open', 'COMMAND_EXECUTION_FAILED'],
      ['link-command', 'link.copyText', 'COMMAND_EXECUTION_FAILED']
    ]);
    dispose();
    anchor.click();
    send(copy);
    expect(invoked).toEqual([{id: 'link.open', args: {url: anchor.href}}, copy]);
  } finally {
    log.mockRestore();
  }
});
