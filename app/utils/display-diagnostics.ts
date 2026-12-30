/**
 * @file Measures Ozone selection, launch request, and first-window display scale, zoom, and DPR.
 *
 * Purpose: one-shot, opt-in measurements used to qualify HiDPI behaviour under
 * WSLg for #455. `app/index.mts` and `app/e2e-entry.mts` resolve
 * `VELOCETTY_DISPLAY_DIAGNOSTICS` through `shouldEnableDisplayDiagnostics`,
 * which enables it only on Linux with the exact value `1`.
 * `app/startup.mts` lazily imports and calls `observeFirstDisplay` only when
 * those entry points pass the enabled flag. The diagnostic emits one
 * `[velocetty-display]` console line without paths or session data.
 */
import {app, screen} from 'electron';
import type {BrowserWindow} from 'electron';
import {z} from 'zod';

type DisplayBackend = 'x11' | 'wayland' | 'headless' | 'auto';
export type DisplayDiagnosticPorts<Window> = Readonly<{
  onceFirstWindow(listener: (window: Window) => void): void;
  watchWindow(window: Window, listeners: Readonly<{loaded: () => void; destroyed: () => void}>): () => void;
  backend(): string;
  requestedBackend(): string;
  scale(window: Window): number;
  zoom(window: Window): number;
  devicePixelRatio(window: Window): Promise<number | null>;
  log(...fields: string[]): void;
}>;

function displayBackend(value: string): DisplayBackend {
  switch (value) {
    case 'x11': {
      return 'x11';
    }
    case 'wayland': {
      return 'wayland';
    }
    case 'headless': {
      return 'headless';
    }
    default: {
      return 'auto';
    }
  }
}

/**
 * Reads the last explicit Ozone selection before the argument separator.
 *
 * @example
 * ```ts
 * requestedOzoneBackend(['--ozone-platform=x11']); // 'x11'
 * requestedOzoneBackend([]); // 'auto'
 * ```
 */
export function requestedOzoneBackend(args: readonly string[]): DisplayBackend {
  let requested: DisplayBackend = 'auto';
  for (const [index, argument] of args.entries()) {
    if (argument === '--') break;
    if (argument === '--ozone-platform') {
      requested = displayBackend(args[index + 1] ?? '');
    } else if (argument.startsWith('--ozone-platform=')) {
      requested = displayBackend(argument.slice('--ozone-platform='.length));
    }
  }
  return requested;
}

/**
 * Converts renderer DPR input to a finite number suitable for diagnostic output.
 *
 * @param value - The renderer result crossing Electron's JavaScript boundary.
 * @returns A finite device-pixel ratio, or `null` for an invalid measurement.
 *
 * @example
 * ```ts
 * parseDevicePixelRatio(1.5); // 1.5
 * parseDevicePixelRatio(Number.POSITIVE_INFINITY); // null
 * ```
 */
export function parseDevicePixelRatio(value: unknown): number | null {
  const parsedDpr = z.number().safeParse(value);
  return parsedDpr.success ? parsedDpr.data : null;
}

/**
 * Creates the one-shot observation flow from the ports supplied by its caller.
 *
 * @param ports - Event, measurement, and logging operations for one runtime.
 * @returns A function that registers the first-window diagnostic.
 *
 * @example
 * ```ts
 * const observe = createDisplayDiagnosticObserver(ports);
 * observe(); // samples one window after its page has loaded
 * ```
 */
export function createDisplayDiagnosticObserver<Window>(ports: DisplayDiagnosticPorts<Window>): () => void {
  return () => {
    ports.onceFirstWindow((window) => {
      const lifecycle = {hasSettled: false, hasStartedSampling: false, cleanupRequested: false};
      let removeListeners: (() => void) | undefined;

      const releaseListeners = () => {
        if (!removeListeners) {
          lifecycle.cleanupRequested = true;
          return;
        }

        const remove = removeListeners;
        removeListeners = undefined;
        remove();
      };
      const reportUnavailable = () => {
        if (lifecycle.hasSettled) return;
        lifecycle.hasSettled = true;
        releaseListeners();
        ports.log('[velocetty-display] unavailable');
      };
      const observeLoadedWindow = () => {
        if (lifecycle.hasSettled || lifecycle.hasStartedSampling) return;
        lifecycle.hasStartedSampling = true;

        try {
          const backend = displayBackend(ports.backend());
          const requestedBackend = displayBackend(ports.requestedBackend());
          const scale = ports.scale(window);
          const zoom = ports.zoom(window);
          void ports.devicePixelRatio(window).then((dpr) => {
            if (lifecycle.hasSettled) return;
            lifecycle.hasSettled = true;
            releaseListeners();
            // Electron may populate the Ozone switch even when argv omitted
            // it. Neither value independently proves the compositor backend.
            ports.log('[velocetty-display]', JSON.stringify({backend, requestedBackend, scale, zoom, dpr}));
          }, reportUnavailable);
        } catch {
          // Electron getters can throw if window teardown races with page load.
          reportUnavailable();
        }
      };

      try {
        removeListeners = ports.watchWindow(window, {
          loaded: observeLoadedWindow,
          destroyed: reportUnavailable
        });
        if (lifecycle.cleanupRequested) releaseListeners();
      } catch {
        // A destroyed window can also reject the listener registration itself.
        reportUnavailable();
      }
    });
  };
}

/** Example: observeFirstDisplay() logs the selected switch, launch request, scale, zoom and DPR. */
export function observeFirstDisplay() {
  const observe = createDisplayDiagnosticObserver<BrowserWindow>({
    onceFirstWindow: (listener) => app.once('browser-window-created', (_event, window) => listener(window)),
    watchWindow: (window, listeners) => {
      const {webContents} = window;
      webContents.once('did-finish-load', listeners.loaded);
      try {
        webContents.once('destroyed', listeners.destroyed);
      } catch (error) {
        webContents.removeListener('did-finish-load', listeners.loaded);
        webContents.removeListener('destroyed', listeners.destroyed);
        throw error;
      }

      return () => {
        webContents.removeListener('did-finish-load', listeners.loaded);
        webContents.removeListener('destroyed', listeners.destroyed);
      };
    },
    backend: () => app.commandLine.getSwitchValue('ozone-platform'),
    requestedBackend: () => requestedOzoneBackend(process.argv),
    scale: (window) => screen.getDisplayMatching(window.getBounds()).scaleFactor,
    zoom: (window) => window.webContents.getZoomFactor(),
    devicePixelRatio: async (window) => {
      const value: unknown = await window.webContents.executeJavaScript('window.devicePixelRatio');
      return parseDevicePixelRatio(value);
    },
    log: (...fields) => console.log(...fields)
  });
  observe();
}
