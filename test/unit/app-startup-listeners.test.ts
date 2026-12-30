/** @file Verify OS open listeners are live while configuration import is pending. */
import {expect, mock, test} from 'bun:test';
import {EventEmitter} from 'node:events';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {registerModuleMock} from '../testUtils/mock-module';

test('startup captures OS opens before its first configuration await', async () => {
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron emits positional event arguments.
  const app = new EventEmitter();
  const delivered: string[] = [];
  let started = false;
  const electron = () => ({app: Object.assign(app, {quit: () => {}})});
  const resolve = createRequire(new URL('../../app/startup.mts', import.meta.url));
  registerModuleMock('electron', electron);
  registerModuleMock(realpathSync(resolve.resolve('electron')), electron);
  registerModuleMock('../../app/desktop-opens', () => ({
    registerDesktopOpens: () => {
      app.on('open-url', (_event, url: string) => delivered.push(url));
      app.on('open-file', (_event, file: string) => delivered.push(file));
      return {bind: () => {}, markWindowCreationReady: () => {}};
    }
  }));
  registerModuleMock('../../app/config', () => ({setup: () => {}}));
  registerModuleMock('../../app/start', () => ({
    startMainProcess: () => {
      started = true;
    }
  }));

  try {
    const {startApplication} = await import('../../app/startup.mjs');
    const pending = startApplication();
    app.emit('open-url', {preventDefault() {}}, 'ssh://host.invalid');
    app.emit('open-file', {preventDefault() {}}, '/fixture/file');
    expect(delivered).toEqual(['ssh://host.invalid', '/fixture/file']);
    await pending;
    expect(started).toBe(true);
  } finally {
    mock.restore();
  }
});
