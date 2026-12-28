/** @file Deliver desktop file and SSH activations to the current or next window. */
import type {BrowserWindow} from 'electron';
import {sshLaunch} from './utils/ssh-launch';
import {sshArgument} from './utils/ssh-arguments';

import {routeOpen} from './window-opens';

/** Example: each Linux protocol launch receives its own process argument. */
export function registerDesktopOpens(app: Electron.App, platform: string, argv: string[]) {
  const open = (url: string) => {
    const launch = sshLaunch(url);
    if (launch) routeOpen<BrowserWindow>(app, (win) => win.launchSsh(launch));
  };
  const launch = sshArgument(platform, argv);
  if (launch) open(launch);
  app.on('second-instance', (_event, args) => {
    const url = sshArgument(platform, args);
    if (url) open(url);
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    open(url);
  });
  app.on('open-file', (_event, path) => {
    routeOpen<BrowserWindow>(app, (win: BrowserWindow) => {
      win.rpc.emit('open file', {path});
    });
  });
}
