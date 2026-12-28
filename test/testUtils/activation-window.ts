/** @file Model only the navigation events consumed by the desktop activation queue. */
import {EventEmitter} from 'node:events';

/** Example: reloadActivationWindow(activationWindow()) begins a full navigation. */
export function activationWindow() {
  // SAFETY: Only the navigation event port is used by queue.bind.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron emits positional arguments.
  return Object.assign({} as Electron.BrowserWindow, {webContents: new EventEmitter()});
}

export function reloadActivationWindow(window: Electron.BrowserWindow) {
  window.webContents.emit('did-start-navigation', {}, '', false, true);
}

export const idleSessions = {launch() {}, failed() {}};

/** Example: pass quietQueueDiagnostics to observe delivery without recording timings. */
export const quietQueueDiagnostics = {
  measureLaunch: (command: () => void) => command(),
  queued() {},
  delivered() {},
  failed(error: unknown) {
    throw error;
  }
};
