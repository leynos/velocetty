/** @file Enforce the terminal preload and sandbox after all window decorators have run. */
import path from 'node:path';
import type {BrowserWindowConstructorOptions} from 'electron';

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
      preload: path.join(appPath, 'preload.cjs')
    }
  });
}
