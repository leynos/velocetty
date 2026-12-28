/** @file Deliver desktop file and SSH activations to the current or next window. */
import type {BrowserWindow} from 'electron';
import {sshArgument} from './utils/ssh-arguments';

import {routeOpen} from './window-opens';

/** Example: each Linux protocol launch receives its own process argument. */
export function registerDesktopOpens(app: Electron.App, platform: string, argv: string[]) {
  const open = (url: string) => routeOpen<BrowserWindow>(app, (win) => win.rpc.emit('open ssh', url));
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
    routeOpen<BrowserWindow>(app, (win: BrowserWindow) => {
      win.rpc.emit('open file', {path});
    });
  });
}
