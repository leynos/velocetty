/** @file Deliver desktop file and SSH activations to the current or next window. */
import type {BrowserWindow} from 'electron';
import {sshArgument} from './utils/ssh-arguments';

type DesktopWindows = Pick<Electron.App, 'windowCallback'> &
  Partial<Pick<Electron.App, 'getLastFocusedWindow' | 'createWindow'>>;

/** Example: an early macOS activation waits for the first ready window. */
function deliver(app: DesktopWindows, callback: (win: BrowserWindow) => void) {
  const lastWindow = app.getLastFocusedWindow?.();
  if (lastWindow) {
    callback(lastWindow);
  } else if (app.createWindow) {
    app.createWindow(callback);
  } else {
    // An activation can arrive before the configuration import finishes.
    const earlier = app.windowCallback;
    app.windowCallback = (window) => {
      earlier?.(window);
      callback(window);
    };
  }
}

/** Example: each Linux protocol launch receives its own process argument. */
export function registerDesktopOpens(app: Electron.App, platform: string, argv: string[]) {
  const open = (url: string) => deliver(app, (win) => win.rpc.emit('open ssh', url));
  const launch = sshArgument(platform, argv);
  if (launch) open(launch);
  app.on('second-instance', (_event, args) => {
    const url = sshArgument(platform, args);
    if (url) open(url);
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (url.length <= 2048 && /^ssh:\/\//i.test(url)) open(url);
  });
  app.on('open-file', (_event, path) => {
    deliver(app, (win: BrowserWindow) => {
      win.rpc.emit('open file', {path});
    });
  });
}
