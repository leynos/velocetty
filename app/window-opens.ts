/** @file Preserve operating-system opens until the destination renderer has installed its listeners. */
import type {BrowserWindow} from 'electron';
import {sshArgument} from './utils/ssh-arguments';
import {sshLaunch} from './utils/ssh-launch';
import type {OpenPermissionStore} from './open-permissions';

type Opens<W> = Array<(win: W) => void>;
type Target<W> = {pendingOpens?: Opens<W>};
type Windows<W> = Target<W> & {
  getLastFocusedWindow?(): W | null;
  createWindow?: (callback: (window: W) => void) => W;
};

/** Example: two files received before the first window exists both wait for its init event. */
export function routeOpen<W extends Target<W>>(app: Windows<W>, open: (window: W) => void) {
  const window = app.getLastFocusedWindow?.();
  if (window) {
    if (window.pendingOpens) window.pendingOpens.push(open);
    else open(window);
  } else if (app.createWindow) {
    app.createWindow(open);
  } else {
    app.pendingOpens ??= [];
    app.pendingOpens.push(open);
  }
}

/** Example: init drains cold opens before those received during decorator imports, exactly once. */
export function deliverOpens<W extends Target<W>>(app: Target<W>, window: W, initial: (window: W) => void) {
  const cold = app.pendingOpens;
  const waiting = window.pendingOpens ?? [];
  delete app.pendingOpens;
  delete window.pendingOpens;
  for (const open of cold ?? [initial]) open(window);
  for (const open of waiting) open(window);
}

/** Example: a file that creates a window replaces its first default session only. */
export function createOpenDelivery<W extends Target<W>>(
  app: Target<W>,
  window: W,
  initial: ((window: W) => void) | undefined,
  defaultSession: (window: W) => void
) {
  let next = initial ?? defaultSession;
  return () => {
    const open = next;
    next = defaultSession;
    deliverOpens(app, window, open);
  };
}

/** Example: register before Electron is ready so Finder events survive application start-up. */
export function registerWindowOpens(
  app: Electron.App,
  permissions: Pick<OpenPermissionStore<BrowserWindow['webContents']>, 'permitOpen'>,
  platform: string = process.platform,
  argv: readonly string[] = process.argv
) {
  app.on('open-file', (event, path) => {
    event.preventDefault();
    routeOpen<BrowserWindow>(app, (win) => {
      permissions.permitOpen(win.webContents, path);
      win.rpc.emit('open file', {path});
    });
  });
  const openSsh = (url: string | undefined) => {
    const launch = url && sshLaunch(url);
    if (launch) routeOpen<BrowserWindow>(app, (win) => win.launchSsh(launch));
  };
  openSsh(sshArgument(platform, argv));
  app.on('second-instance', (_event, args) => openSsh(sshArgument(platform, args)));
  app.on('open-url', (event, url) => {
    event.preventDefault();
    openSsh(url);
  });
}
