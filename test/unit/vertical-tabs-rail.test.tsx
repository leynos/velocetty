/** @file Tests the bundled rail's tab controls, decorations, and subscription lifecycle. */
import React, {act} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

import {afterEach, beforeEach, expect, mock, spyOn, test} from 'bun:test';

import type {ITab, TabsProps} from '../../typings/hyper';
import {setupHappyDom} from '../testUtils/happy-dom';
import {registerModuleMock} from '../testUtils/mock-module';
import {registerPluginsModuleMocks} from '../testUtils/plugins-mock';
import {waitFor} from '../testUtils/wait-for';

let cleanupHappyDom: (() => void) | null = null;
const railElement = React.createRef<HTMLElement>();
const rowClicked = mock(() => {});
let badgeText = '!';
let decorationListener: (() => void) | null = null;
let Rail: typeof import('../../lib/bundled-plugins/velocetty-vertical-tabs/rail').VerticalTabsRail;
const onChange = mock((_uid: string) => {});
const onClose = mock((_uid: string) => {});
const openNewTab = mock((_profile: string) => {});
const unsubscribe = mock(() => {
  decorationListener = null;
});

const tab = (uid: string, title: string, isActive = false, hasActivity = false): ITab => ({
  uid,
  title,
  isActive,
  hasActivity,
  tabType: 'terminal'
});

const propsFor = (tabs: ITab[]): TabsProps => ({
  tabs,
  borderColor: '#333',
  backgroundColor: '#111',
  onChange,
  onClose,
  fullScreen: false,
  defaultProfile: 'default',
  profiles: [{name: 'default', config: {}}],
  openNewTab
});

beforeEach(async () => {
  cleanupHappyDom = await setupHappyDom();
  badgeText = '!';
  rowClicked.mockClear();
  onChange.mockClear();
  onClose.mockClear();
  openNewTab.mockClear();
  unsubscribe.mockClear();
  decorationListener = null;
  registerPluginsModuleMocks({
    getTabProps: (source, _parent, props) => ({
      ...props,
      onClick: rowClicked,
      tabDecoration: {
        badges: [
          {text: badgeText, icon: 'fallback', tooltip: 'Alert'},
          {icon: '★', tooltip: 'Pinned'}
        ]
      },
      tabIndex: source.tabIndex
    }),
    subscribeTabDecorationUpdates: (listener) => {
      decorationListener = listener;
      return unsubscribe;
    }
  });
  registerModuleMock('../../lib/components/new-tab', () => ({
    default: ({openNewTab: open}: Pick<TabsProps, 'openNewTab'>) => (
      <button type="button" onClick={() => open('default')} aria-label="New Tab">
        New Tab
      </button>
    )
  }));
  ({VerticalTabsRail: Rail} = await import(
    `../../lib/bundled-plugins/velocetty-vertical-tabs/rail.tsx?rail_test=${Date.now()}`
  ));
});

afterEach(() => {
  cleanupHappyDom?.();
  cleanupHappyDom = null;
  mock.restore();
});

const mount = async (tabs: ITab[]) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async (nextTabs: ITab[]) => {
    await act(async () => {
      flushSync(() => root.render(<Rail {...propsFor(nextTabs)} ref={railElement} />));
      await waitFor(0);
    });
  };
  await render(tabs);
  const unmount = async () => {
    await act(async () => {
      root.unmount();
      await waitFor(0);
    });
    container.remove();
  };
  return {container, render, unmount};
};

const dispatch = async (element: Element, event: Event) => {
  await act(async () => {
    element.dispatchEvent(event);
    await waitFor(0);
  });
};

test('shows Settings alone and keeps its controls available', async () => {
  const settings = {...tab('settings', 'Settings', true), tabType: 'settings' as const};
  const view = await mount([settings]);
  try {
    expect(view.container.querySelectorAll('nav')).toHaveLength(1);
    expect(view.container.querySelectorAll('li')).toHaveLength(1);
    expect(view.container.querySelector('[aria-current="page"]')?.textContent).toContain('Settings');
    const newTab = view.container.querySelector('[aria-label="New Tab"]');
    expect(newTab).not.toBeNull();
    if (!newTab) throw new Error('New Tab control missing');
    await dispatch(newTab, new globalThis.window.MouseEvent('click', {bubbles: true}));
    expect(openNewTab).toHaveBeenCalledWith('default');
  } finally {
    await view.unmount();
  }
});

test('selects by uid, closes by middle click, and navigates by arrow key', async () => {
  const view = await mount([tab('a', '同名', true), tab('b', '同名', false, true)]);
  try {
    const rows = view.container.querySelectorAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[1].querySelector('[aria-label="Activity"]')).not.toBeNull();
    expect(rows[1].textContent).toContain('!');
    const second = rows[1].querySelector('button');
    if (!second) throw new Error('Second tab control missing');
    await dispatch(second, new globalThis.window.MouseEvent('click', {bubbles: true}));
    expect(onChange).toHaveBeenCalledWith('b');
    await dispatch(second, new globalThis.window.MouseEvent('auxclick', {bubbles: true, button: 1}));
    expect(onClose).toHaveBeenCalledWith('b');
    await dispatch(second, new globalThis.window.KeyboardEvent('keydown', {bubbles: true, key: 'ArrowUp'}));
    expect(onChange).toHaveBeenCalledWith('a');
    const close = rows[1].querySelector('[aria-label="Close 同名"]');
    if (!close) throw new Error('Close tab control missing');
    await dispatch(close, new globalThis.window.MouseEvent('click', {bubbles: true}));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(rowClicked).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

test('refreshes decorations and releases its listener on disable', async () => {
  const view = await mount([tab('a', 'A', true)]);
  try {
    expect(decorationListener).toEqual(expect.any(Function));
    expect(view.container.querySelector('[title="Alert"]')?.textContent).toBe('!');
    expect(view.container.querySelector('[title="Pinned"]')?.textContent).toBe('★');
    badgeText = 'updated';
    await act(async () => {
      decorationListener?.();
      await waitFor(0);
    });
    expect(view.container.querySelector('[title="Alert"]')?.textContent).toBe('updated');
  } finally {
    await view.unmount();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('keeps long Unicode titles and duplicate labels distinct by uid under overflow', async () => {
  const title = '同名 — 𝄞'.repeat(20);
  const tabs = Array.from({length: 25}, (_, index) => tab(`root-${index}`, title, index === 24));
  const view = await mount(tabs);
  try {
    expect(view.container.querySelectorAll('li')).toHaveLength(25);
    expect(view.container.querySelectorAll(`button[title="${title}"]`)).toHaveLength(25);
    expect(view.container.querySelector('[aria-current="page"]')?.getAttribute('title')).toBe(title);
    const first = view.container.querySelector('li button');
    if (!first) throw new Error('First tab control missing');
    await dispatch(first, new globalThis.window.MouseEvent('click', {bubbles: true}));
    expect(onChange).toHaveBeenCalledWith('root-0');
  } finally {
    await view.unmount();
  }
});

test('a pending scroll is never used as cleanup on tab switch or rail removal', async () => {
  const scroll = spyOn(globalThis.window.Element.prototype, 'scrollIntoView').mockImplementation(() =>
    Promise.resolve()
  );
  const view = await mount([tab('a', 'First', true), tab('b', 'Second')]);
  try {
    await view.render([tab('a', 'First'), tab('b', 'Second', true)]);
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll).toHaveBeenLastCalledWith({block: 'nearest'});
  } finally {
    await view.unmount();
  }
});

test('arrow navigation stays on the remaining tab after its neighbours are removed', async () => {
  const survivor = tab('b', 'B', true);
  const view = await mount([tab('a', 'A'), survivor, tab('c', 'C')]);
  try {
    const button = view.container.querySelector<HTMLButtonElement>('button[title="B"]');
    if (!button) throw new Error('Expected the active rail button');
    button.focus();
    await view.render([survivor]);
    for (const key of ['ArrowUp', 'ArrowDown', 'Enter']) {
      const event = new globalThis.window.KeyboardEvent('keydown', {bubbles: true, cancelable: true, key});
      await dispatch(button, event);
      expect(event.defaultPrevented).toBe(key !== 'Enter');
      expect(document.activeElement === button).toBe(true);
    }
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

test('successive Down presses move keyboard focus with the selection', async () => {
  const view = await mount([tab('a', 'A', true), tab('b', 'B', false), tab('c', 'C', false)]);
  try {
    const buttons = view.container.querySelectorAll<HTMLButtonElement>('li > button:first-child');
    buttons[0].focus();
    for (const index of [1, 2]) {
      await dispatch(
        buttons[index - 1],
        new globalThis.window.KeyboardEvent('keydown', {bubbles: true, key: 'ArrowDown'})
      );
      expect(document.activeElement === buttons[index]).toBe(true);
    }
    await dispatch(buttons[2], new globalThis.window.KeyboardEvent('keydown', {bubbles: true, key: 'ArrowUp'}));
    expect(document.activeElement === buttons[1]).toBe(true);
    expect(onChange.mock.calls).toEqual([['b'], ['c'], ['b']]);
  } finally {
    await view.unmount();
  }
});

test('the rail forwards its ref and bubbles selection clicks', async () => {
  const view = await mount([tab('a', 'A', true)]);
  try {
    const button = view.container.querySelector('li button');
    if (!button) throw new Error('Expected a selectable row');
    await dispatch(button, new globalThis.window.MouseEvent('click', {bubbles: true}));
    expect(rowClicked).toHaveBeenCalledTimes(1);
    expect(railElement.current === view.container.querySelector('nav')).toBe(true);
  } finally {
    await view.unmount();
  }
  expect(railElement.current).toBeNull();
});
