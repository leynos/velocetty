/** @file Enforce the terminal preload and sandbox after all window decorators have run. */
import path from 'node:path';
import type {BrowserWindowConstructorOptions} from 'electron';

/** Example: preloadPath('/app', true) selects `/app/preload.e2e.cjs`. */
export const preloadPath = (appPath: string, isE2e: boolean): string =>
  path.join(appPath, isE2e ? 'preload.e2e.cjs' : 'preload.cjs');

/** Example: createTerminalWindow(BrowserWindow, decorated, app.getAppPath()) applies the trusted preferences last. */
export function createTerminalWindow<T>(
  Window: new (options: BrowserWindowConstructorOptions) => T,
  decorated: BrowserWindowConstructorOptions,
  appPath: string
): T {
  return new Window({
    ...decorated,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      navigateOnDragDrop: false,
      preload: preloadPath(appPath, process.env.RUN_E2E === '1')
    }
  });
}
