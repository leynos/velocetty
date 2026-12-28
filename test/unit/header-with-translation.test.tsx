/**
 * @file Verifies translated ARIA labels in the header view exported from
 * `lib/containers/header.ts`.
 *
 * Invariants:
 * - The translation fixture must continue to expose stable ARIA label strings
 *   for the menu and window-control buttons.
 * - The rendered header must inject those translated labels into the expected
 *   button controls when the header is mounted in Happy DOM.
 *
 * Cross-links:
 * - Container: `lib/containers/header.ts`
 * - Translation hook usage: `lib/hooks/use-translation.ts`
 */
import React from 'react';
import type {HeaderConnectedProps} from '../../lib/containers/header';
import {createRoot} from 'react-dom/client';
import {act} from 'react';

import Immutable from 'seamless-immutable';

import {afterEach, beforeEach, expect, mock, test} from 'bun:test';

import {SETTINGS_TAB_UID} from '../../lib/settings/tab-contracts';
import {setupHappyDom} from '../testUtils/happy-dom';
import {registerModuleMock} from '../testUtils/mock-module';
import {registerPluginsModuleMocks} from '../testUtils/plugins-mock';
import {waitFor} from '../testUtils/wait-for';

type HeaderWithTranslationComponent = typeof import('../../lib/containers/header.ts').HeaderWithTranslation;

const translatedLabels = {
  openMenuAria: 'Open menu',
  minimizeWindowAria: 'Minimize window',
  maximizeWindowAria: 'Maximize window',
  restoreWindowAria: 'Restore window',
  closeWindowAria: 'Close window'
};

/**
 * Builds the profile collection the header receives from the store.
 *
 * `seamless-immutable` rather than a hand-rolled `asMutable`: the component
 * renders `props.profiles.asMutable({deep: true})`, and the store value really
 * is an `Immutable` array. Faking the method on a plain array would model the
 * call site, not the value it is given.
 */
const makeProfiles = () => Immutable([{name: 'default', config: {}}]);

/** The props the header hands its tab strip, captured for the tab-label test. */
type TabsProps = Readonly<{tabs: readonly Readonly<{uid: string; title: string}>[]}>;
let lastTabsProps: TabsProps | null = null;

const TabsMock = React.forwardRef<unknown, TabsProps>((props, _ref) => {
  lastTabsProps = props;
  return null;
});

const makeHeaderProps = (overrides: Partial<HeaderConnectedProps> = {}): HeaderConnectedProps => ({
  isMac: false,
  tabs: [{uid: 'tab-1', title: 'Shell', isActive: true, hasActivity: false}],
  // The store keeps activity markers as an immutable record, so an empty one
  // has to be built the same way the reducer builds it. The annotation keeps
  // the empty-literal type from collapsing to `Record<never, boolean>`.
  activeMarkers: Immutable<Record<string, boolean>>({}),
  borderColor: '#555',
  backgroundColor: '#111',
  maximized: false,
  fullScreen: false,
  showHamburgerMenu: '',
  showWindowControls: '',
  defaultProfile: 'default',
  onCloseTab: () => {},
  onChangeTab: () => {},
  maximize: () => {},
  unmaximize: () => {},
  openHamburgerMenu: () => {},
  minimize: () => {},
  close: () => {},
  openNewTab: () => {},
  ...overrides,
  profiles: overrides.profiles ?? makeProfiles()
});

let HeaderWithTranslation: HeaderWithTranslationComponent;
let cleanupHappyDom: (() => void) | null = null;
let windowRequireDescriptor: PropertyDescriptor | undefined;
let hadWindowRequireMock = false;
let moduleInstanceCounter = 0;

const restoreWindowRequire = () => {
  if (!Object.hasOwn(globalThis, 'window')) {
    return;
  }
  const windowApi = globalThis.window;

  if (windowRequireDescriptor) {
    Object.defineProperty(windowApi, 'require', windowRequireDescriptor);
    windowRequireDescriptor = undefined;
    hadWindowRequireMock = false;
    return;
  }

  if (hadWindowRequireMock) {
    Reflect.deleteProperty(windowApi, 'require');
    hadWindowRequireMock = false;
  }
};

const registerHeaderWithTranslationMocks = () => {
  const windowApi = globalThis.window;
  registerModuleMock('../../lib/rpc', () => ({default: {on: mock(() => {}), emit: mock(() => {})}}));
  const mockedIpcRenderer = {
    invoke: mock(async () => ({})),
    on: mock(() => {}),
    send: mock(() => {}),
    removeAllListeners: mock(() => {}),
    removeListener: mock(() => {})
  };

  if (Object.hasOwn(globalThis, 'window')) {
    windowRequireDescriptor = Object.getOwnPropertyDescriptor(windowApi, 'require');
    Object.defineProperty(windowApi, 'require', {
      configurable: true,
      value: (moduleName: string) => {
        if (moduleName !== 'electron') {
          throw new Error(`Unexpected require in test: ${moduleName}`);
        }
        return {
          ipcRenderer: mockedIpcRenderer
        };
      }
    });
    hadWindowRequireMock = true;
  }

  registerModuleMock('electron', () => ({
    ipcRenderer: mockedIpcRenderer
  }));

  registerPluginsModuleMocks();

  // Bun may resolve this import with or without the `.tsx` suffix, so both
  // module IDs must be mocked to keep the tabs component consistently stubbed.
  registerModuleMock('../../lib/components/tabs', () => ({default: TabsMock}));
  registerModuleMock('../../lib/components/tabs.tsx', () => ({default: TabsMock}));
};

const loadHeaderWithTranslation = async () => {
  mock.restore();
  cleanupHappyDom?.();
  cleanupHappyDom = null;
  cleanupHappyDom = await setupHappyDom();
  registerHeaderWithTranslationMocks();
  moduleInstanceCounter += 1;
  ({HeaderWithTranslation} = await import(
    `../../lib/containers/header.ts?header-with-translation=${moduleInstanceCounter}`
  ));
};

beforeEach(async () => {
  lastTabsProps = null;
  await loadHeaderWithTranslation();
});

afterEach(() => {
  try {
    restoreWindowRequire();
  } finally {
    cleanupHappyDom?.();
    cleanupHappyDom = null;
    mock.restore();
  }
});

const renderHeaderWithTranslation = async (overrides: Partial<HeaderConnectedProps> = {}) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const props = makeHeaderProps(overrides);

  await act(async () => {
    root.render(React.createElement(HeaderWithTranslation, props));
    await waitFor(0);
  });

  const cleanup = async () => {
    await act(async () => {
      root.unmount();
      await waitFor(0);
    });
    container.remove();
  };

  return {container, root, cleanup};
};

test.serial('injects translated window-control and menu aria labels', async () => {
  const {container, cleanup} = await renderHeaderWithTranslation();

  try {
    expect(container.querySelector(`button[aria-label="${translatedLabels.openMenuAria}"]`)).toBeTruthy();
    expect(container.querySelector(`button[aria-label="${translatedLabels.minimizeWindowAria}"]`)).toBeTruthy();
    expect(container.querySelector(`button[aria-label="${translatedLabels.maximizeWindowAria}"]`)).toBeTruthy();
    expect(container.querySelector(`button[aria-label="${translatedLabels.restoreWindowAria}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${translatedLabels.closeWindowAria}"]`)).toBeTruthy();
  } finally {
    await cleanup();
  }
});

test.serial('uses restore label when window is maximized', async () => {
  const {container, cleanup} = await renderHeaderWithTranslation({maximized: true});

  try {
    expect(container.querySelector(`button[aria-label="${translatedLabels.restoreWindowAria}"]`)).toBeTruthy();
    expect(container.querySelector(`button[aria-label="${translatedLabels.maximizeWindowAria}"]`)).toBeNull();
  } finally {
    await cleanup();
  }
});

test.serial('the settings tab takes the translated label and a terminal keeps its title', async () => {
  const {cleanup} = await renderHeaderWithTranslation({
    tabs: [
      {uid: 'tab-1', title: 'Shell', isActive: false, hasActivity: false},
      {uid: SETTINGS_TAB_UID, title: 'A stale title', isActive: true, hasActivity: false}
    ]
  });

  try {
    expect(lastTabsProps?.tabs.map((tab) => tab.title)).toEqual(['Shell', 'Settings']);
  } finally {
    await cleanup();
  }
});
