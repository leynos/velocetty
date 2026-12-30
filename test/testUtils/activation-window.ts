/** @file Model only the navigation events consumed by the desktop activation queue. */
import {EventEmitter} from 'node:events';

/** Example: the desktop adapter binds navigation events to activationWindow(). */
export function activationWindow() {
  // SAFETY: Only the desktop adapter consumes the navigation event port.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron emits positional arguments.
  return Object.assign({} as Electron.BrowserWindow, {webContents: new EventEmitter()});
}

export const idleSessions = {launch() {}, failed() {}};

/** Example: pass quietQueueDiagnostics to observe delivery without recording timings. */
export const quietQueueDiagnostics = {
  measureLaunch: (command: () => void) => command(),
  queued() {},
  delivered() {},
  deliveryFailed(failure: unknown) {
    throw new Error('Unexpected queued delivery failure', {cause: failure});
  },
  failed(error: unknown) {
    throw error;
  }
};
