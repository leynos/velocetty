/** @file Build native window defaults from explicit host and configuration values.
 * window.ts passes host settings to createWindowOptions before constructing the BrowserWindow.
 */
import type {BrowserWindowConstructorOptions} from 'electron';
import type {configOptions} from '@shared/types/config';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';

/** Builds Electron options before plugin decoration. Example: createWindowOptions(cfg, {width: 800}, host). */
export function createWindowOptions(
  cfg: Pick<configOptions, 'backgroundColor'>,
  options: BrowserWindowConstructorOptions,
  host: Readonly<{platform: string; debug: boolean; isDev: boolean; icon: string}>
): BrowserWindowConstructorOptions {
  return {
    minWidth: 370,
    minHeight: 190,
    backgroundColor: toElectronBackgroundColor(cfg.backgroundColor || '#000'),
    titleBarStyle: 'hiddenInset',
    title: 'Hyper.app',
    // we want to go frameless on Windows and Linux
    frame: host.platform === 'darwin',
    transparent: host.platform === 'darwin',
    icon: host.icon,
    show: host.debug || host.isDev,
    acceptFirstMouse: true,
    webPreferences: {
      nodeIntegration: true,
      navigateOnDragDrop: true,
      contextIsolation: false
    },
    ...options
  };
}
