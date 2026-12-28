/** @file Deliver desktop file and SSH activations to the current or next window. */
import type {OpenPermissionStore} from './open-permissions';
import {failureKind} from './utils/launch-diagnostics';
import {inspectSshLaunch, sshExecutable} from './utils/ssh-launch';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue} from './window-opens';

function desktopDiagnostics() {
  return {
    failed(error: unknown) {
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
  {platform, argv, env}: Readonly<{platform: string; argv: string[]; env: Readonly<{SystemRoot?: string}>}>,
  permissions: Pick<OpenPermissionStore<Electron.WebContents>, 'permitOpen'>
) {
  const queue = createOpenQueue(app, desktopDiagnostics());
  const executable = sshExecutable(platform, env);
  const open = (url: string) => {
    const launch = inspectSshLaunch({raw: url, shell: executable});
    if (launch.kind === 'ssh') queue.ssh(launch);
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
  return queue;
}
