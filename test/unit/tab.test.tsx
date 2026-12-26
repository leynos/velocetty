/** @file Checks the tab selector and close button mouse and keyboard behaviour. */
import React, {act} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

import {expect, test} from 'bun:test';

import Tab from '../../lib/components/tab';
import type {TabProps} from '../../typings/hyper';
import {setupHappyDom} from '../testUtils/happy-dom';

const requireTabButton = (container: HTMLElement): HTMLButtonElement => {
  const button = container.querySelector<HTMLButtonElement>('li button:not([aria-label])');
  if (!button) throw new Error('Expected the tab selector button to be present.');
  return button;
};

const requireCloseButton = (container: HTMLElement): HTMLButtonElement => {
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Close Terminal"]');
  if (!button) throw new Error('Expected the accessible close button to be present.');
  return button;
};

const renderTab = async (overrides: Partial<TabProps> = {}) => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let selected = 0;
  let closed = 0;
  let pluginClicks = 0;
  const props: TabProps = {
    borderColor: '#333',
    hasActivity: false,
    isActive: false,
    isFirst: false,
    isLast: false,
    onClick: () => {
      pluginClicks += 1;
    },
    onClose: () => {
      closed += 1;
    },
    onSelect: () => {
      selected += 1;
    },
    text: 'Terminal',
    ...overrides
  };

  await act(async () => {
    flushSync(() => root.render(React.createElement(Tab, props)));
  });

  return {cleanup, container, root, selected: () => selected, closed: () => closed, pluginClicks: () => pluginClicks};
};

const unmount = async (root: ReturnType<typeof createRoot>, cleanup: () => void) => {
  await act(async () => root.unmount());
  cleanup();
};

test('selects an inactive tab and forwards the bubbled click to plugins', async () => {
  const rendered = await renderTab();
  try {
    await act(async () => requireTabButton(rendered.container).click());
    expect(rendered.selected()).toBe(1);
    expect(rendered.pluginClicks()).toBe(1);
  } finally {
    await unmount(rendered.root, rendered.cleanup);
  }
});

test('does not select the active tab', async () => {
  const rendered = await renderTab({isActive: true});
  try {
    await act(async () => requireTabButton(rendered.container).click());
    expect(rendered.selected()).toBe(0);
  } finally {
    await unmount(rendered.root, rendered.cleanup);
  }
});

test('closes the tab on middle-button mouse-up', async () => {
  const rendered = await renderTab();
  try {
    await act(async () => {
      requireTabButton(rendered.container).dispatchEvent(
        new globalThis.window.MouseEvent('mouseup', {bubbles: true, button: 1})
      );
    });
    expect(rendered.closed()).toBe(1);
  } finally {
    await unmount(rendered.root, rendered.cleanup);
  }
});

test('keeps the close button named and prevents its click reaching plugins', async () => {
  const rendered = await renderTab();
  try {
    const closeButton = requireCloseButton(rendered.container);
    expect(closeButton.getAttribute('aria-label')).toBe('Close Terminal');
    await act(async () => closeButton.click());
    expect(rendered.closed()).toBe(1);
    expect(rendered.pluginClicks()).toBe(0);
  } finally {
    await unmount(rendered.root, rendered.cleanup);
  }
});

test('selects an inactive tab when the browser dispatches its keyboard click', async () => {
  const rendered = await renderTab();
  try {
    const button = requireTabButton(rendered.container);
    button.focus();
    await act(async () => {
      button.dispatchEvent(new globalThis.window.MouseEvent('click', {bubbles: true, button: 0, detail: 0}));
    });
    expect(rendered.selected()).toBe(1);
    expect(rendered.pluginClicks()).toBe(1);
  } finally {
    await unmount(rendered.root, rendered.cleanup);
  }
});
