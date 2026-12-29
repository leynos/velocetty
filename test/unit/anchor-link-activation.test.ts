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

function fixture(successfulCommand = false) {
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
      if (successfulCommand) return {status: 'ok'};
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

test('primary click and context menu cancel navigation and stop at the document boundary', () => {
  const {anchor, dispose} = fixture(true);
  let clickReachedAnchor = false;
  let contextMenuReachedAnchor = false;
  anchor.addEventListener('click', () => {
    clickReachedAnchor = true;
  });
  anchor.addEventListener('contextmenu', () => {
    contextMenuReachedAnchor = true;
  });

  const click = new globalThis.window.MouseEvent('click', {button: 0, bubbles: true, cancelable: true});
  anchor.dispatchEvent(click);
  const contextMenu = new globalThis.window.MouseEvent('contextmenu', {button: 2, bubbles: true, cancelable: true});
  anchor.dispatchEvent(contextMenu);

  expect(click.defaultPrevented).toBe(true);
  expect(contextMenu.defaultPrevented).toBe(true);
  expect(clickReachedAnchor).toBe(false);
  expect(contextMenuReachedAnchor).toBe(false);
  dispose();
});

test('a focused anchor uses the same native click path for Enter activation', () => {
  const {anchor, invoked, dispose} = fixture(true);
  anchor.focus();
  // Browsers turn Enter on a focused anchor into the native click event this document listener handles.
  anchor.click();
  expect(invoked).toEqual([{id: 'link.open', args: {url: anchor.href}}]);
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
