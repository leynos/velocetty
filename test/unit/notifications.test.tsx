/** @file Checks that update installation uses a keyboard-operable Restart button. */
import React, {act} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

import {expect, test} from 'bun:test';

import Notifications from '../../lib/components/notifications';
import type {NotificationsProps} from '../../typings/hyper';
import {setupHappyDom} from '../testUtils/happy-dom';

test('renders Restart as a button and invokes the install handler', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let installCount = 0;
  const props: NotificationsProps = {
    fontShowing: false,
    fontSize: 12,
    fontText: '12px',
    resizeShowing: false,
    cols: 80,
    rows: 24,
    updateShowing: true,
    updateVersion: '1.0.0',
    updateNote: null,
    updateReleaseUrl: null,
    updateCanInstall: true,
    messageShowing: false,
    messageText: null,
    messageURL: null,
    messageDismissable: null,
    onDismissFont: () => {},
    onDismissResize: () => {},
    onDismissUpdate: () => {},
    onDismissMessage: () => {},
    onUpdateInstall: () => {
      installCount += 1;
    }
  };

  try {
    await act(async () => {
      flushSync(() => root.render(React.createElement(Notifications, props)));
    });
    const button = container.querySelector<HTMLButtonElement>('button');
    expect(button).toBeTruthy();
    if (!button) throw new Error('Expected the Restart control to be a button.');
    expect(button.textContent).toBe('Restart');
    await act(async () => button.click());
    expect(installCount).toBe(1);
  } finally {
    await act(async () => root.unmount());
    cleanup();
  }
});
