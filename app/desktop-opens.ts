/** @file Deliver desktop file and SSH activations to the current or next window. */
import {sshLaunch, sshExecutable} from './utils/ssh-launch';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue} from './window-opens';

/** Example: Linux launches one application process per desktop activation. */
export function registerDesktopOpens(
  app: Electron.App,
  platform: string,
  argv: string[],
  env: Readonly<{SystemRoot?: string}>
) {
  const queue = createOpenQueue(app);
  const executable = sshExecutable(platform, env);
  const open = (url: string) => {
    const launch = sshLaunch(url, executable);
    if (launch) queue.ssh(launch);
    else console.warn('[desktop-open]', {category: 'invalid-ssh-url'});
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
