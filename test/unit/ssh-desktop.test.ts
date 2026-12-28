/** @file Exercise OS protocol routing with fake windows and no SSH connection. */
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import {deliverOpens} from '../../app/window-opens';
import {registerDesktopOpens} from '../../app/desktop-opens';
import {sshArgument} from '../../app/utils/ssh-arguments';
import {sshLaunch, type SshLaunch} from '../../app/utils/ssh-launch';

function desktop(platform: string, args: string[]) {
  // SAFETY: Only Electron's event registration and window callback ports are used.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Model the Electron App event API.
  const app = new EventEmitter() as Electron.App;
  const urls: string[] = [];
  // SAFETY: The fake supplies the main SSH launch port used by desktop routing.
  const window = Object.assign({} as Electron.BrowserWindow, {
    launchSsh: (launch: SshLaunch) => urls.push(launch.shellArgs.join(' '))
  });
  registerDesktopOpens(app, platform, args);
  return {app, urls, window};
}

for (const platform of ['win32', 'linux']) {
  test(`${platform} routes a protocol activation on initial and subsequent launches`, () => {
    const url = 'ssh://alice@host.example.:22';
    const {app, urls, window} = desktop(platform, ['hyper', '--', url]);
    expect(urls).toEqual([]);
    deliverOpens<Electron.BrowserWindow>(app, window, () => urls.push('default'));
    app.getLastFocusedWindow = () => window;
    app.emit('second-instance', {}, ['hyper', 'ssh://host2']);
    expect(urls).toEqual(['-l alice -p 22 host.example.', 'host2']);
    expect(sshLaunch(url)).toMatchObject({kind: 'ssh', shellArgs: ['-l', 'alice', '-p', '22', 'host.example.']});
  });
}

test('only the final desktop URL is considered and macOS waits for open-url', () => {
  expect(sshArgument('linux', ['hyper', 'ssh://host', 'directory'])).toBeUndefined();
  expect(sshArgument('win32', ['hyper', 'https://example.org'])).toBeUndefined();
  const {app, urls, window} = desktop('darwin', ['hyper', 'ssh://unused']);
  for (const name of ['first', 'second']) app.emit('open-url', {preventDefault() {}}, `ssh://${name}`);
  deliverOpens<Electron.BrowserWindow>(app, window, () => urls.push('default'));
  expect(urls).toEqual(['first', 'second']);
});

test('a focused window buffers gestures through init and reload exactly once', () => {
  const {app, urls, window} = desktop('linux', ['hyper', 'ssh://first']);
  app.getLastFocusedWindow = () => window;
  const send = (host: string) => app.emit('second-instance', {}, ['hyper', 'ssh://' + host]);
  const ready = () => deliverOpens<Electron.BrowserWindow>(app, window, () => urls.push('default'));
  window.pendingOpens = [];
  send('second');
  expect(urls).toEqual([]);
  ready();
  send('third');
  window.pendingOpens = [];
  send('fourth');
  expect(urls).toEqual(['first', 'second', 'third']);
  ready();
  expect(urls.slice(3)).toEqual(['default', 'fourth']);
});

test('a refused cold activation leaves the default terminal available', () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const url = 'ssh://example.org/not-a-host';
    const {app, urls, window} = desktop(platform, ['hyper', url]);
    if (platform === 'darwin') app.emit('open-url', {preventDefault() {}}, url);
    deliverOpens<Electron.BrowserWindow>(app, window, () => urls.push('default'));
    expect(urls).toEqual(['default']);
  }
});
