/**
 * @file Builds an isolated Term component harness for unit tests.
 *
 * The harness stubs the heavy renderer dependencies that `Term` pulls in and
 * loads a cache-busted copy of the component, so each suite gets its own class
 * identity and module state.
 *
 * Invariants:
 * - Module mocks installed here must only cover dependencies that no other
 *   suite imports directly. Bun's `mock.module` registry is process-wide and
 *   suites run concurrently, so mocking an app module would leak into them.
 * - Every harness is paired with `cleanup`, which restores the global mocks and
 *   releases the Happy DOM lease.
 *
 * Cross-links:
 * - Component under test: `lib/components/term.tsx`
 * - Transport double: `test/testUtils/transport-mock.ts`
 */
import {randomUUID} from 'node:crypto';

import {mock} from 'bun:test';

import {resetInputSendTimestamps} from '@shared/constants/runtime-telemetry';

import type {RendererClipboardServices} from '../../lib/components/clipboard-services-context';
import {createWindowClipboardConsentLimiter} from '../../lib/utils/osc52';
import {setupHappyDom} from './happy-dom';
import {registerModuleMock} from './mock-module';
import {registerPluginsModuleMocks} from './plugins-mock';
import {createTransportMock} from './transport-mock';

type TransportMock = ReturnType<typeof createTransportMock>['transportMock'];

const registerTermModuleMocks = (transportMock: TransportMock, colorAlpha = 1) => {
  registerModuleMock('../../lib/transport/electron-ipc-transport', () => ({transport: transportMock}));

  // Stub heavy renderer dependencies that Term pulls in transitively.
  registerModuleMock('electron', () => ({
    shell: {openExternal: mock(async () => {})},
    ipcRenderer: {
      invoke: mock(async () => ({})),
      on: mock(() => {}),
      send: mock(() => {}),
      removeAllListeners: mock(() => {}),
      removeListener: mock(() => {})
    }
  }));
  registerModuleMock('color', () => ({
    default: () => ({
      alpha() {
        return colorAlpha;
      },
      hex() {
        return '#000000';
      }
    })
  }));
  // Keep the real xterm constructor available to scrollbar and keyboard integration tests.
  registerModuleMock('@xterm/addon-fit', () => ({FitAddon: class {}}));
  registerModuleMock('@xterm/addon-image', () => ({ImageAddon: class {}}));
  registerModuleMock('@xterm/addon-ligatures', () => ({LigaturesAddon: class {}}));
  registerModuleMock('@xterm/addon-search', () => ({SearchAddon: class {}}));
  registerModuleMock('@xterm/addon-unicode11', () => ({Unicode11Addon: class {}}));
  registerModuleMock('@xterm/addon-web-links', () => ({WebLinksAddon: class {}}));
  registerModuleMock('@xterm/addon-webgl', () => ({
    WebglAddon: class {
      onContextLoss() {}
      dispose() {}
    }
  }));
  registerModuleMock('@xterm/xterm/css/xterm.css', () => ({}));
  registerModuleMock('../../lib/terms', () => ({default: {}}));
  registerPluginsModuleMocks();
  registerModuleMock('../../lib/components/search-box', () => ({default: () => null}));
};

type TermModule = typeof import('../../lib/components/term').default;

export type TermTestHarness = {
  Term: TermModule;
  cleanup: () => void;
  /**
   * Builds a `Term` from the minimal prop subset the constructor needs.
   *
   * `T` defaults to the full class; suites that exercise a private or
   * partially arranged surface name the narrower shape they have set up.
   */
  createTermInstance: <T = InstanceType<TermModule>>(uid: string, clipboardServices?: RendererClipboardServices) => T;
  transportMock: TransportMock;
};

/**
 * Creates a Term class whose constructor accepts a minimal prop subset.
 *
 * Example:
 * - `const {Term} = await createTermTestHarness()` then
 *   `new Term({uid, ref_: mock(() => {})})`.
 */
export const createTermTestHarness = async (cacheKey = 'term_harness', colorAlpha = 1): Promise<TermTestHarness> => {
  const cleanupHappyDom = await setupHappyDom();
  const {transportMock} = createTransportMock();
  let cleanupCalled = false;

  const cleanup = () => {
    if (cleanupCalled) {
      return;
    }
    cleanupCalled = true;
    try {
      mock.restore();
      resetInputSendTimestamps();
    } finally {
      cleanupHappyDom();
    }
  };

  try {
    registerTermModuleMocks(transportMock, colorAlpha);
    const {default: Term} = await import(`../../lib/components/term.tsx?${cacheKey}=${randomUUID()}`);
    // Each harness loads its own cache-busted module, so the shared renderer
    // registry must start empty or deduplication would leak across suites.
    Term.rendererTypes = {};
    resetInputSendTimestamps();

    const defaultClipboardServices: RendererClipboardServices = {
      limiter: createWindowClipboardConsentLimiter(),
      report: () => {}
    };
    const createTermInstance = <T = InstanceType<TermModule>>(
      uid: string,
      clipboardServices = defaultClipboardServices
    ): T => {
      // The constructor accepts the partial prop set the tests actually read.
      return new Term({
        uid,
        ref_: mock(() => {}),
        cursorColor: '#ffffff',
        borderColor: '#000000',
        clipboardServices
      });
    };

    return {Term, cleanup, createTermInstance, transportMock};
  } catch (error) {
    cleanup();
    throw error;
  }
};

/**
 * Runs `run` against a fresh harness and always tears the harness down.
 *
 * Example:
 * - `await withTermTestHarness(({Term, transportMock}) => { ... })`.
 */
export const withTermTestHarness = async (run: (harness: TermTestHarness) => Promise<void> | void) => {
  const harness = await createTermTestHarness();
  try {
    await run(harness);
  } finally {
    harness.cleanup();
  }
};
