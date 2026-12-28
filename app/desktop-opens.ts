/** @file Deliver desktop file and SSH activations to the current or next window. */
import {failureKind, recordLaunchOutcome} from './utils/launch-diagnostics';
import {inspectSshAddress} from './utils/ssh-address';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue} from './window-opens';

function desktopDiagnostics() {
  return {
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
export function registerDesktopOpens(app: Electron.App, platform: string, argv: string[]) {
  const queue = createOpenQueue(app, desktopDiagnostics());
  const open = (url: string) => {
    const launch = inspectSshAddress(url);
    recordLaunchOutcome(launch.kind === 'destination' ? 'ssh-accepted' : 'ssh-rejected');
    if (launch.kind === 'destination') queue.ssh(launch);
    else console.warn('[desktop-open]', {category: 'invalid-ssh-url', reason: launch.reason});
  };
  const launch = sshArgument(platform, argv);
  if (launch) open(launch);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    open(url);
  });
  app.on('open-file', (_event, path) => queue.route((window) => window.rpc.emit('open file', {path})));
  return queue;
}
