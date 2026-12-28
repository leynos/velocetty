/** @file Register OS activation events and compose their process-queue routes. */
import {
  createDesktopActivationRoutes,
  createDesktopQueueDiagnostics,
  type DesktopOpenLogger
} from './desktop-activation';
import type {LaunchDiagnostics} from './utils/launch-diagnostics';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue, type OpenQueue} from './window-opens';

export type DesktopWindowOpenBinding = Readonly<Pick<OpenQueue, 'bind'>>;

/** Example: Linux launches one application process per desktop activation. */
export function registerDesktopOpens(
  app: Electron.App,
  platform: string,
  argv: string[],
  services: {diagnostics: LaunchDiagnostics; log: DesktopOpenLogger}
): DesktopWindowOpenBinding {
  const queue = createOpenQueue(app, createDesktopQueueDiagnostics(services));
  const routes = createDesktopActivationRoutes({queue, ...services});
  const launch = sshArgument(platform, argv);
  if (launch) routes.openSsh(launch);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    routes.openSsh(url);
  });
  app.on('open-file', (_event, path) => routes.openFile(path));
  return {bind: queue.bind};
}
