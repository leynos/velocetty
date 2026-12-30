/** @file Verifies the one-shot display diagnostic mapping, measurements, and bounded logs. */
import {afterEach, expect, mock, spyOn, test} from 'bun:test';

import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

import type {DisplayDiagnosticPorts} from '../../app/utils/display-diagnostics';
import {importFresh} from '../testUtils/import-fresh';
import {registerModuleMock} from '../testUtils/mock-module';

const appRequire = createRequire(fileURLToPath(new URL('../../app/updater.ts', import.meta.url)));
const electronPath = realpathSync(appRequire.resolve('electron'));
const privateValue = 'PRIVATE_DISPLAY_VALUE';

const flushMeasurement = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

type WindowDouble = Readonly<{
  getBounds: () => Readonly<{x: number; y: number; width: number; height: number}>;
  webContents: Readonly<{
    once: (event: string, listener: () => void) => void;
    removeListener: (event: string, listener: () => void) => void;
    getZoomFactor: () => number;
    executeJavaScript: (source: string) => Promise<number | string | null>;
  }>;
}>;

type BrowserWindowCreatedListener = (_event: unknown, window: WindowDouble) => void;

afterEach(() => {
  mock.restore();
});

/** Imports the production observer with Electron ports that record each boundary call. */
const loadObserver = async (ozonePlatform: string, dpr: () => Promise<number | string | null>) => {
  const registrations: string[] = [];
  const queriedSwitches: string[] = [];
  const evaluatedScripts: string[] = [];
  const boundsReads: Array<Readonly<{x: number; y: number; width: number; height: number}>> = [];
  const zoomReads: WindowDouble[] = [];
  const webContentsListeners = new Map<string, () => void>();
  const webContentsListenerRegistrations: string[] = [];
  const webContentsListenerRemovals: string[] = [];
  let firstWindowListener: BrowserWindowCreatedListener | undefined;
  let loadRegistrations = 0;

  const window: WindowDouble = {
    getBounds: () => ({x: 0, y: 0, width: 900, height: 600}),
    webContents: {
      once: (event, listener) => {
        webContentsListenerRegistrations.push(event);
        if (event === 'did-finish-load') loadRegistrations += 1;
        webContentsListeners.set(event, listener);
      },
      removeListener: (event, listener) => {
        webContentsListenerRemovals.push(event);
        if (webContentsListeners.get(event) === listener) webContentsListeners.delete(event);
      },
      getZoomFactor: () => {
        zoomReads.push(window);
        return 1.25;
      },
      executeJavaScript: (source) => {
        evaluatedScripts.push(source);
        return dpr();
      }
    }
  };
  const watchWindow = (_window: WindowDouble, listeners: Readonly<{loaded: () => void; destroyed: () => void}>) => {
    window.webContents.once('did-finish-load', listeners.loaded);
    window.webContents.once('destroyed', listeners.destroyed);
    return () => {
      window.webContents.removeListener('did-finish-load', listeners.loaded);
      window.webContents.removeListener('destroyed', listeners.destroyed);
    };
  };

  const electronMock = () => ({
    app: {
      once: (event: string, listener: BrowserWindowCreatedListener) => {
        registrations.push(event);
        firstWindowListener = listener;
      },
      commandLine: {
        getSwitchValue: (name: string) => {
          queriedSwitches.push(name);
          return ozonePlatform;
        }
      }
    },
    screen: {
      getDisplayMatching: (bounds: Readonly<{x: number; y: number; width: number; height: number}>) => {
        boundsReads.push(bounds);
        return {scaleFactor: 1.5};
      }
    }
  });
  registerModuleMock('electron', electronMock);
  registerModuleMock(electronPath, electronMock);

  const log = spyOn(console, 'log').mockImplementation(() => {});
  const diagnostics = await importFresh<typeof import('../../app/utils/display-diagnostics')>(
    '../../app/utils/display-diagnostics',
    `display_diagnostics_${crypto.randomUUID()}`
  );

  return {
    boundsReads,
    createDisplayDiagnosticObserver: diagnostics.createDisplayDiagnosticObserver,
    evaluatedScripts,
    invokeFirstWindow: (candidate: WindowDouble) => {
      if (!firstWindowListener) throw new Error('First-window listener has not been registered.');
      firstWindowListener({}, candidate);
    },
    emitWebContentsEvent: (event: string) => {
      const listener = webContentsListeners.get(event);
      if (listener) {
        webContentsListeners.delete(event);
        listener();
      }
    },
    activeWebContentsListeners: () => [...webContentsListeners.keys()],
    webContentsListenerRegistrations,
    webContentsListenerRemovals,
    watchWindow,
    loadRegistrations: () => loadRegistrations,
    log,
    observeFirstDisplay: diagnostics.observeFirstDisplay,
    parseDevicePixelRatio: diagnostics.parseDevicePixelRatio,
    requestedOzoneBackend: diagnostics.requestedOzoneBackend,
    queriedSwitches,
    registrations,
    window
  };
};

test('observeFirstDisplay samples the first loaded window once and evaluates the DPR expression', async () => {
  const observer = await loadObserver('wayland', () => Promise.resolve(2));

  observer.observeFirstDisplay();

  expect(observer.registrations).toEqual(['browser-window-created']);
  observer.invokeFirstWindow(observer.window);
  expect(observer.webContentsListenerRegistrations).toEqual(['did-finish-load', 'destroyed']);
  expect(observer.loadRegistrations()).toBe(1);
  expect(observer.log).not.toHaveBeenCalled();

  observer.emitWebContentsEvent('did-finish-load');
  await flushMeasurement();

  expect(observer.queriedSwitches).toEqual(['ozone-platform']);
  expect(observer.boundsReads).toEqual([{x: 0, y: 0, width: 900, height: 600}]);
  expect(observer.evaluatedScripts).toEqual(['window.devicePixelRatio']);
  expect(observer.log).toHaveBeenCalledTimes(1);
  expect(observer.log).toHaveBeenCalledWith(
    '[velocetty-display]',
    JSON.stringify({backend: 'wayland', requestedBackend: 'auto', scale: 1.5, zoom: 1.25, dpr: 2})
  );
  expect(observer.activeWebContentsListeners()).toEqual([]);
  observer.emitWebContentsEvent('destroyed');
  await flushMeasurement();
  expect(observer.log).toHaveBeenCalledTimes(1);
});

test('requested Ozone backend reads argv before the separator without guessing the selected backend', async () => {
  const diagnostics = await loadObserver('x11', () => Promise.resolve(2));
  expect(diagnostics.requestedOzoneBackend([])).toBe('auto');
  expect(diagnostics.requestedOzoneBackend(['--ozone-platform=wayland'])).toBe('wayland');
  expect(diagnostics.requestedOzoneBackend(['--ozone-platform', 'headless'])).toBe('headless');
  expect(diagnostics.requestedOzoneBackend(['--ozone-platform=x11', '--ozone-platform=wayland'])).toBe('wayland');
  expect(diagnostics.requestedOzoneBackend(['--', '--ozone-platform=x11'])).toBe('auto');
  expect(diagnostics.requestedOzoneBackend(['--ozone-platform=private'])).toBe('auto');
});

test('maps supported backends and defaults unset or unknown values to auto', async () => {
  const diagnostics = await loadObserver('', () => Promise.resolve(2));
  const cases = [
    {source: 'x11', expected: 'x11'},
    {source: 'wayland', expected: 'wayland'},
    {source: 'headless', expected: 'headless'},
    {source: '', expected: 'auto'},
    {source: privateValue, expected: 'auto'}
  ] as const;

  for (const {source, expected} of cases) {
    const output: string[][] = [];
    const ports: DisplayDiagnosticPorts<object> = {
      onceFirstWindow: (listener) => listener({}),
      watchWindow: (_window, listeners) => {
        listeners.loaded();
        return () => {};
      },
      backend: () => source,
      requestedBackend: () => source,
      scale: () => 1,
      zoom: () => 1,
      devicePixelRatio: async () => 2,
      log: (...fields) => output.push(fields)
    };
    const observe = diagnostics.createDisplayDiagnosticObserver(ports);

    observe();
    await flushMeasurement();

    expect(output).toEqual([
      [
        '[velocetty-display]',
        JSON.stringify({backend: expected, requestedBackend: expected, scale: 1, zoom: 1, dpr: 2})
      ]
    ]);
    expect(JSON.stringify(output)).not.toContain(privateValue);
  }
});

test('logs only the fixed unavailable marker when renderer evaluation rejects', async () => {
  const observer = await loadObserver(privateValue, () => Promise.reject(new Error(`DPR failed at ${privateValue}`)));

  observer.observeFirstDisplay();
  observer.invokeFirstWindow(observer.window);
  observer.emitWebContentsEvent('did-finish-load');
  await flushMeasurement();

  expect(observer.log.mock.calls).toEqual([['[velocetty-display] unavailable']]);
  expect(JSON.stringify(observer.log.mock.calls)).not.toContain(privateValue);
});

test('replaces non-numeric renderer results with null', async () => {
  const observer = await loadObserver('x11', () => Promise.resolve(privateValue));

  observer.observeFirstDisplay();
  observer.invokeFirstWindow(observer.window);
  observer.emitWebContentsEvent('did-finish-load');
  await flushMeasurement();

  expect(observer.log).toHaveBeenCalledWith(
    '[velocetty-display]',
    JSON.stringify({backend: 'x11', requestedBackend: 'auto', scale: 1.5, zoom: 1.25, dpr: null})
  );
  expect(JSON.stringify(observer.log.mock.calls)).not.toContain(privateValue);
});

test('bounds non-finite DPR values to null before logging', async () => {
  const diagnostics = await loadObserver('x11', () => Promise.resolve(1));
  const nonFiniteValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

  for (const value of nonFiniteValues) {
    expect(diagnostics.parseDevicePixelRatio(value)).toBeNull();
  }

  const observer = await loadObserver('x11', () => Promise.resolve(Number.POSITIVE_INFINITY));
  observer.observeFirstDisplay();
  observer.invokeFirstWindow(observer.window);
  observer.emitWebContentsEvent('did-finish-load');
  await flushMeasurement();

  expect(observer.log).toHaveBeenCalledWith(
    '[velocetty-display]',
    JSON.stringify({backend: 'x11', requestedBackend: 'auto', scale: 1.5, zoom: 1.25, dpr: null})
  );
});

type SynchronousFailure = 'backend' | 'scale' | 'zoom' | 'destroyed-window' | 'destroyed-before-load';

const createFailurePorts = (
  failure: SynchronousFailure,
  failureValue: Error,
  output: string[][]
): DisplayDiagnosticPorts<object> => {
  const window = {};
  const fail = (): never => {
    throw failureValue;
  };
  const ports: DisplayDiagnosticPorts<object> = {
    onceFirstWindow: (listener) => listener(window),
    watchWindow: (_window, listeners) => {
      listeners.loaded();
      return () => {};
    },
    backend: () => 'wayland',
    requestedBackend: () => 'wayland',
    scale: () => 1.5,
    zoom: () => 1.25,
    devicePixelRatio: async () => 2,
    log: (...fields) => output.push(fields)
  };
  const failureOverrides: Record<SynchronousFailure, Partial<DisplayDiagnosticPorts<object>>> = {
    backend: {backend: fail},
    scale: {scale: fail},
    zoom: {zoom: fail},
    'destroyed-window': {scale: fail},
    'destroyed-before-load': {watchWindow: fail}
  };

  return {...ports, ...failureOverrides[failure]};
};

test('bounds synchronous first-loaded measurement failures to the unavailable marker', async () => {
  const diagnostics = await loadObserver('wayland', () => Promise.resolve(2));
  const failureCases = [
    {failure: 'backend', message: 'backend failed'},
    {failure: 'scale', message: 'scale failed'},
    {failure: 'zoom', message: 'zoom failed'},
    {failure: 'destroyed-window', message: 'Object has been destroyed'},
    {failure: 'destroyed-before-load', message: 'Window became unavailable before load'}
  ] as const;

  for (const {failure, message} of failureCases) {
    const output: string[][] = [];
    const failureValue = new Error(`${message}: ${privateValue}`);
    const ports = createFailurePorts(failure, failureValue, output);
    const observe = diagnostics.createDisplayDiagnosticObserver(ports);

    expect(() => observe()).not.toThrow();
    expect(output).toEqual([['[velocetty-display] unavailable']]);
    expect(JSON.stringify(output)).not.toContain(privateValue);
  }
});

test('a window destroyed before did-finish-load reports unavailable and removes stale listeners', async () => {
  const observer = await loadObserver('wayland', () => Promise.resolve(2));

  observer.observeFirstDisplay();
  observer.invokeFirstWindow(observer.window);
  observer.emitWebContentsEvent('destroyed');
  await flushMeasurement();

  expect(observer.log.mock.calls).toEqual([['[velocetty-display] unavailable']]);
  expect(observer.activeWebContentsListeners()).toEqual([]);
  expect(observer.webContentsListenerRemovals).toEqual(['did-finish-load', 'destroyed']);

  observer.emitWebContentsEvent('did-finish-load');
  await flushMeasurement();

  expect(observer.log).toHaveBeenCalledTimes(1);
  expect(observer.evaluatedScripts).toEqual([]);
});

test('teardown during an asynchronous DPR read wins once over a late success', async () => {
  const dprResolvers: Array<(value: number) => void> = [];
  const dpr = new Promise<number>((resolve) => {
    dprResolvers.push(resolve);
  });
  const observer = await loadObserver('wayland', () => dpr);

  observer.observeFirstDisplay();
  observer.invokeFirstWindow(observer.window);
  observer.emitWebContentsEvent('did-finish-load');
  observer.emitWebContentsEvent('destroyed');
  await flushMeasurement();

  expect(observer.log.mock.calls).toEqual([['[velocetty-display] unavailable']]);
  expect(observer.activeWebContentsListeners()).toEqual([]);

  const [resolveDpr] = dprResolvers;
  expect(resolveDpr).toBeDefined();
  resolveDpr(2);
  await flushMeasurement();

  expect(observer.log).toHaveBeenCalledTimes(1);
  expect(observer.log.mock.calls).toEqual([['[velocetty-display] unavailable']]);
});
