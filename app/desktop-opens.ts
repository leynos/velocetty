/** @file Register OS activation events and compose their process-queue routes. */
import {
  createDesktopActivationRoutes,
  createDesktopQueueDiagnostics,
  type DesktopOpenLogger
} from './desktop-activation';
import type {OpenPermissionStore} from './open-permissions';
import type {LaunchDiagnostics} from './utils/launch-diagnostics';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue, type OpenQueue} from './window-opens';

export type DesktopWindowOpenBinding = Readonly<Pick<OpenQueue, 'bind'>>;

/** Example: Linux launches one application process per desktop activation. */
export function registerDesktopOpens(
  app: Electron.App,
  {platform, argv}: Readonly<{platform: string; argv: readonly string[]}>,
  permissions: Pick<OpenPermissionStore<Electron.WebContents>, 'permitOpen'>,
  services: Readonly<{diagnostics: LaunchDiagnostics; log: DesktopOpenLogger}>
): DesktopWindowOpenBinding {
  const queue = createOpenQueue(app, createDesktopQueueDiagnostics(services));
  const routes = createDesktopActivationRoutes({queue, permissions, ...services});
  const launch = sshArgument(platform, argv);
  if (launch) routes.openSsh(launch);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    routes.openSsh(url);
  });
  app.on('open-file', (event, path) => {
    event.preventDefault();
    routes.openFile(path);
  });
  return {bind: queue.bind};
}
