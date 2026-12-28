/** @file Deliver desktop file and SSH activations to the current or next window. */
import type {OpenPermissionStore} from './open-permissions';
import {failureKind, type LaunchDiagnostics} from './utils/launch-diagnostics';
import {inspectSshAddress} from './utils/ssh-address';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue} from './window-opens';

function desktopDiagnostics({recordLaunchOutcome, measure}: LaunchDiagnostics) {
  return {
    measureLaunch: (command: () => void) => measure('launch', command),
    failed(error: unknown) {
      recordLaunchOutcome('ssh-launch-failed');
      console.warn('[desktop-open]', {category: 'ssh-launch-failed', kind: failureKind(error)});
    },
    queued(count: number) {
      console.debug('[desktop-open]', {category: 'queued', count});
    },
    delivered(count: number) {
      console.debug('[desktop-open]', {category: 'delivered', count});
    }
  };
}

/** Example: Linux launches one application process per desktop activation. */
export function registerDesktopOpens(
  app: Electron.App,
  {platform, argv}: Readonly<{platform: string; argv: string[]}>,
  permissions: Pick<OpenPermissionStore<Electron.WebContents>, 'permitOpen'>,
  services: {diagnostics: LaunchDiagnostics; executable: string}
) {
  const {diagnostics} = services;
  const queue = createOpenQueue(app, desktopDiagnostics(diagnostics));
  const open = (url: string) => {
    const launch = inspectSshAddress(url);
    diagnostics.recordLaunchOutcome(launch.kind === 'destination' ? 'ssh-accepted' : 'ssh-rejected');
    if (launch.kind === 'destination') queue.ssh(launch);
    else console.warn('[desktop-open]', {category: 'invalid-ssh-url', reason: launch.reason});
  };
  const launch = sshArgument(platform, argv);
  if (launch) open(launch);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    open(url);
  });
  app.on('open-file', (event, path) => {
    event.preventDefault();
    queue.route((window) => {
      permissions.permitOpen(window.webContents, path);
      window.rpc.emit('open file', {path});
    });
  });
  return {...queue, ...services};
}

export type DesktopOpens = ReturnType<typeof registerDesktopOpens>;
