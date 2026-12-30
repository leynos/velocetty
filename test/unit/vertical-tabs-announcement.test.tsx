/** @file Verify repeated live-region updates across keyboard and pointer moves. */
import React, {act} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {afterEach, beforeEach, expect, mock, test} from 'bun:test';
import type {ITab, TabsProps} from '../../typings/hyper';
import {setupHappyDom} from '../testUtils/happy-dom';
import {registerModuleMock} from '../testUtils/mock-module';
import {registerPluginsModuleMocks} from '../testUtils/plugins-mock';
import {waitFor} from '../testUtils/wait-for';

let cleanupHappyDom: (() => void) | null = null;
let Rail: typeof import('../../lib/bundled-plugins/velocetty-vertical-tabs/rail').VerticalTabsRail;
const onMoveTab = mock<React.ComponentProps<typeof Rail>['onMoveTab']>(() => {});
const tab = (uid: string, isActive = false): ITab => ({
  uid,
  title: uid.toUpperCase(),
  isActive,
  hasActivity: false,
  tabType: 'terminal'
});

beforeEach(async () => {
  cleanupHappyDom = await setupHappyDom();
  onMoveTab.mockClear();
  registerPluginsModuleMocks({
    getTabProps: (_tab, _parent, props) => props,
    subscribeTabDecorationUpdates: () => () => {}
  });
  registerModuleMock('../../lib/components/new-tab', () => ({default: () => <button type="button">New tab</button>}));
  ({VerticalTabsRail: Rail} = await import(
    `../../lib/bundled-plugins/velocetty-vertical-tabs/rail.tsx?announcement_test=${Date.now()}`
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
    const props: TabsProps = {
      tabs: nextTabs,
      borderColor: '#333',
      backgroundColor: '#111',
      onChange: () => {},
      onClose: () => {},
      fullScreen: false,
      defaultProfile: 'default',
      profiles: [{name: 'default', config: {}}],
      openNewTab: () => {}
    };
    await act(async () => {
      flushSync(() => root.render(<Rail {...props} onMoveTab={onMoveTab} />));
      await waitFor(0);
    });
  };
  await render(tabs);
  return {
    container,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    }
  };
};

const dispatch = async (element: Element, event: Event) => {
  await act(async () => {
    element.dispatchEvent(event);
    await waitFor(0);
  });
};

const pointer = (type: string, y: number) =>
  new globalThis.window.PointerEvent(type, {
    bubbles: true,
    pointerId: 7,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    clientX: 60,
    clientY: y
  });

const moveDown = () =>
  new globalThis.window.KeyboardEvent('keydown', {bubbles: true, key: 'ArrowDown', altKey: true, shiftKey: true});

test('an identical keyboard announcement replaces the live-region child after a pointer reorder', async () => {
  const ordered = [tab('a', true), tab('b'), tab('c')];
  const view = await mount(ordered);
  try {
    const rail = view.container.querySelector('nav');
    const list = rail?.querySelector('ul');
    const status = rail?.querySelector('output');
    if (!rail || !list || !status) throw new Error('Expected a mounted rail and live region');
    rail.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 120, 150);
    list.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 120, 150);

    const firstMove = view.container.querySelector<HTMLButtonElement>('[data-rail-select-uid="a"]');
    if (!firstMove) throw new Error('Missing first tab');
    await dispatch(firstMove, moveDown());
    const firstAnnouncement = status.firstElementChild;
    const message = 'Moved tab from position 1 to position 2 of 3';
    expect(firstAnnouncement?.textContent).toBe(message);

    await view.render([ordered[1], ordered[0], ordered[2]]);
    const source = view.container.querySelector<HTMLButtonElement>('[data-rail-select-uid="a"]');
    const target = view.container.querySelector<HTMLLIElement>('[data-terminal-tab-uid="b"]');
    if (!source || !target) throw new Error('Missing pointer drag rows');
    source.setPointerCapture = () => {};
    source.hasPointerCapture = () => false;
    target.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 120, 50);
    await dispatch(source, pointer('pointerdown', 75));
    await dispatch(source, pointer('pointermove', 10));
    await dispatch(source, pointer('pointerup', 10));
    expect(onMoveTab.mock.calls).toEqual([
      ['a', 'b', 'after'],
      ['a', 'b', 'before']
    ]);

    await view.render(ordered);
    const secondMove = view.container.querySelector<HTMLButtonElement>('[data-rail-select-uid="a"]');
    if (!secondMove) throw new Error('Missing restored first tab');
    await dispatch(secondMove, moveDown());
    expect(status.textContent).toBe(message);
    expect(status.firstElementChild).not.toBe(firstAnnouncement);
    expect(firstAnnouncement?.isConnected).toBe(false);
  } finally {
    await view.unmount();
  }
});
