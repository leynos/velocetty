/** @file Verifies Hyper subscribes and unsubscribes via transport lifecycle. */
import React, {act} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

import {afterEach, beforeEach, describe, expect, mock, test} from 'bun:test';

import type {HyperProps} from '../../typings/hyper';
import {createCommandRegistryModuleStub} from '../testUtils/command-registry-mock';
import {setupHappyDom} from '../testUtils/happy-dom';
import {registerModuleMock} from '../testUtils/mock-module';
import {registerPluginsModuleMocks} from '../testUtils/plugins-mock';
import {createTransportMock} from '../testUtils/transport-mock';
import {waitFor} from '../testUtils/wait-for';

const {transportMock, resetTransportMock} = createTransportMock();

/** The terminal actions the container's hooks reach. */
let selectAllMock = mock(() => {});
let focusMock = mock(() => {});

type HyperComponent = React.ComponentType<HyperProps>;

/**
 * Register module mocks needed by Hyper transport lifecycle tests.
 */
const registerHyperModuleMocks = () => {
  // Re-register before importing Hyper to keep this suite stable if another
  // file calls mock.restore() earlier in the same Bun process.
  registerModuleMock('../../lib/transport/electron-ipc-transport', () => ({transport: transportMock}));
  registerPluginsModuleMocks({}, {defaultExportMode: 'self'});
  registerModuleMock('../../lib/containers/header', () => ({HeaderContainer: () => null}));
  registerModuleMock('../../lib/containers/notifications', () => ({default: () => null}));
  selectAllMock = mock(() => {});
  focusMock = mock(() => {});
  registerModuleMock('../../lib/containers/terms', () => ({
    default: (props: {ref_: (terms: unknown) => void}) => {
      props.ref_({
        getTermByUid: () => ({focus: focusMock}),
        getActiveTerm: () => ({selectAll: selectAllMock})
      });
      return null;
    }
  }));
  registerModuleMock('mousetrap', () => ({
    default: () => ({
      stopCallback: () => false,
      bind() {},
      reset() {}
    })
  }));
  registerModuleMock('../../lib/command-registry', () => ({
    createCommandRegistryModule: () => createCommandRegistryModuleStub(),
    getRegisteredKeys: async () => ({}),
    getCommandHandler: () => {},
    shouldPreventDefault: () => false
  }));
};

let Hyper: HyperComponent;

let cleanupHappyDom: (() => void) | null = null;

let moduleInstanceCounter = 0;

const loadHyperComponent = async () => {
  registerHyperModuleMocks();
  cleanupHappyDom = await setupHappyDom();
  // Provide window.rpc stub for any residual plugin-API references.
  Object.assign(globalThis, {
    rpc: {
      on: () => {},
      off: () => {},
      removeListener: () => {}
    }
  });
  moduleInstanceCounter += 1;
  ({default: Hyper} = await import(`../../lib/containers/hyper.tsx?hyper_transport=${moduleInstanceCounter}`));
};

beforeEach(async () => {
  resetTransportMock();
  await loadHyperComponent();
}, 15_000);

afterEach(() => {
  cleanupHappyDom?.();
  cleanupHappyDom = null;
  mock.restore();
});

const buildHyperProps = (overrides: Partial<HyperProps> = {}): HyperProps => ({
  isSettingsOpen: false,
  isSettingsSurfaceActive: false,
  isMac: false,
  customCSS: '',
  uiFontFamily: 'sans-serif',
  borderColor: '#000',
  activeSession: null,
  backgroundColor: '#000',
  maximized: false,
  fullScreen: false,
  verticalTabs: false,
  lastConfigUpdate: 1,
  ...overrides
});

const setupHyperContainer = () => {
  const container = document.createElement('div');
  document.body.append(container);
  return createRoot(container);
};

const mountHyper = async (root: ReturnType<typeof createRoot>, overrides: Partial<HyperProps> = {}) => {
  await act(async () => {
    flushSync(() => {
      root.render(React.createElement(Hyper, buildHyperProps(overrides)));
    });
    await waitFor(0);
  });
};

const unmountHyper = async (root: ReturnType<typeof createRoot>) => {
  await act(async () => {
    root.unmount();
    await waitFor(0);
  });
};

describe('Hyper transport subscription lifecycle', () => {
  test.serial('subscribes to term selectAll on mount via transport', async () => {
    const root = setupHyperContainer();
    await mountHyper(root);

    const onCall = transportMock.on.mock.calls.find((call) => call[0] === 'term selectAll');

    expect(onCall).toBeDefined();
    expect(onCall?.[1]).toEqual(expect.any(Function));

    await unmountHyper(root);
  });

  test.serial('unsubscribes from term selectAll on unmount via transport', async () => {
    const root = setupHyperContainer();
    await mountHyper(root);
    await unmountHyper(root);

    const offCall = transportMock.off.mock.calls.find((call) => call[0] === 'term selectAll');

    expect(offCall).toBeDefined();
    expect(offCall?.[1]).toEqual(expect.any(Function));
  });

  test.serial('uses the same listener reference for on and off', async () => {
    const root = setupHyperContainer();
    await mountHyper(root);

    const onCall = transportMock.on.mock.calls.find((call) => call[0] === 'term selectAll');
    const onListener = onCall?.[1];

    await unmountHyper(root);

    const offCall = transportMock.off.mock.calls.find((call) => call[0] === 'term selectAll');
    const offListener = offCall?.[1];

    expect(onListener).toBe(offListener);
  });

  test.serial('Select All is not subscribed while settings owns input', async () => {
    const root = setupHyperContainer();
    await mountHyper(root, {isSettingsSurfaceActive: true});

    expect(transportMock.on.mock.calls.some(([event]) => event === 'term selectAll')).toBe(false);

    await act(async () => {
      flushSync(() => {
        root.render(React.createElement(Hyper, buildHyperProps({isSettingsSurfaceActive: false})));
      });
      await waitFor(0);
    });

    const onCall = transportMock.on.mock.calls.find(([event]) => event === 'term selectAll');
    expect(onCall).toBeDefined();
    onCall?.[1]();
    expect(selectAllMock).toHaveBeenCalledTimes(1);

    await unmountHyper(root);
  });

  test.serial('returning from settings focuses the active session', async () => {
    const root = setupHyperContainer();
    await mountHyper(root, {activeSession: 'session-1'});
    // The mount effect and the return-focus effect both run on the first
    // render; the assertions count the increments after that.
    const focusedOnMount = focusMock.mock.calls.length;

    await act(async () => {
      flushSync(() => {
        root.render(
          React.createElement(Hyper, buildHyperProps({activeSession: 'session-1', isSettingsSurfaceActive: true}))
        );
      });
      await waitFor(0);
    });
    expect(focusMock.mock.calls.length).toBe(focusedOnMount);

    await act(async () => {
      flushSync(() => {
        root.render(
          React.createElement(Hyper, buildHyperProps({activeSession: 'session-1', isSettingsSurfaceActive: false}))
        );
      });
      await waitFor(0);
    });
    expect(focusMock.mock.calls.length).toBe(focusedOnMount + 1);

    await unmountHyper(root);
  });
});
