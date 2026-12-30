/** @file Verify update and download notification links at click time.
 * The suite exercises notifications.
 */
import {afterAll, expect, mock, spyOn, test} from 'bun:test';
import {act, createElement} from 'react';
import {createRoot} from 'react-dom/client';

import type {RendererBridge} from '@shared/ipc/bridge';
import type {NotificationsProps} from '../../typings/hyper';
import {setupHappyDom} from '../testUtils/happy-dom';
import {importFresh} from '../testUtils/import-fresh';
import {registerModuleMock} from '../testUtils/mock-module';

const sent: Array<[string, unknown]> = [];
let initListener: ((event: Electron.IpcRendererEvent, uid: string, profile: string) => void) | undefined;

const ipcRenderer = {
  invoke: async (_channel: string, ..._args: unknown[]) => null,
  once: (_channel: string, listener: typeof initListener) => {
    initListener = listener;
  },
  on: () => {},
  removeListener: () => {},
  send: (channel: string, payload: unknown) => sent.push([channel, payload]),
  sendSync: () => null
};

const electron = () => ({ipcRenderer, webFrame: {setZoomFactor: () => {}}});
registerModuleMock('electron', electron);

test('update and download links validate their current destination when clicked', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const root = createRoot(container);
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const previousBridge = Object.getOwnPropertyDescriptor(globalThis, 'velocetty');

  try {
    const preload = await importFresh<typeof import('../../preload/bridge')>(
      '../../preload/bridge',
      'notifications_links_preload'
    );
    const bridge: RendererBridge = preload.createRendererBridge();
    if (!initListener) throw new Error('Preload did not subscribe to init');
    // SAFETY: createRendererBridge ignores this event and uses the following uid/profile arguments.
    initListener({} as Electron.IpcRendererEvent, 'notification-window', 'work');
    Object.defineProperty(globalThis, 'velocetty', {configurable: true, value: bridge});

    const {default: Notifications} = await importFresh<typeof import('../../lib/components/notifications')>(
      '../../lib/components/notifications',
      'notifications_links_component'
    );

    const props: NotificationsProps = {
      updateShowing: true,
      updateVersion: '4.0.0',
      updateNote: null,
      updateReleaseUrl: 'https://example.org/download',
      updateCanInstall: false,
      onDismissFont: () => {},
      onDismissResize: () => {},
      onDismissUpdate: () => {},
      onDismissMessage: () => {},
      onUpdateInstall: () => {}
    };
    await act(async () => {
      root.render(createElement(Notifications, props));
    });

    const links = [...container.querySelectorAll('a')];
    const updateLink = links.find((link) => link.textContent.trim() === 'notes');
    const downloadLink = links.find((link) => link.textContent.trim() === 'Download');
    if (!updateLink || !downloadLink) {
      throw new Error('Expected update notes and download links to render');
    }

    await act(async () => {
      updateLink.href = 'https://example.org/notes';
      updateLink.click();
      updateLink.href = 'ssh://example.org/notes';
      updateLink.click();

      downloadLink.href = 'https://example.org/download';
      downloadLink.click();
      downloadLink.href = 'file:///private/package';
      downloadLink.click();
    });

    expect(sent).toEqual([
      ['notification-window', {ev: 'open external', data: {url: 'https://example.org/notes'}}],
      ['notification-window', {ev: 'open external', data: {url: 'https://example.org/download'}}]
    ]);
    expect(warn.mock.calls).toEqual([
      ['[notification]', {category: 'invalid-web-link'}],
      ['[notification]', {category: 'invalid-web-link'}]
    ]);
  } finally {
    warn.mockRestore();
    if (previousBridge) {
      Object.defineProperty(globalThis, 'velocetty', previousBridge);
    } else {
      Reflect.deleteProperty(globalThis, 'velocetty');
    }
    await act(async () => {
      root.unmount();
    });
    cleanup();
  }
});

afterAll(() => mock.restore());
