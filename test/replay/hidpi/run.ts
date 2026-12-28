/** @file Measure a single Linux application launch. Example: bun test/replay/hidpi/run.ts "$REPORT" default canvas */
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {measure} from './measure';
import {decodeInApp} from './codec';
import {digest} from './raster';
import type {ElectronApplication} from 'playwright';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment} from '../../e2e/electron-e2e-helpers';
import {configuration, launch} from './launch';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import xterm from '../../../node_modules/xterm/package.json';

const config = configuration(process.argv.slice(2), process.env);
const {directory} = config;
const lookup = async (id: number) => {
  const result = await promisify(execFile)('xprop', ['-id', String(id), '_NET_WM_PID'], {timeout: 3000});
  return result.stdout;
};
const save = (name: string, data: Buffer | string) => writeFile(path.join(directory, name), data, {flag: 'wx'});
const saveJson = (name: string, data: unknown) => save(name, JSON.stringify(data, null, 2));

async function targetHostWindow(app: ElectronApplication) {
  // Target only this disposable window when capturing from the host.
  const title = `Velocetty-HiDPI-${app.process().pid}`;
  await app.evaluate(({BrowserWindow}, label) => BrowserWindow.getAllWindows()[0].setTitle(label), title);
  return title;
}

async function requestHostCapture(app: ElectronApplication) {
  if (!config.hostCapture) return null;
  const title = await targetHostWindow(app);
  await saveJson('ready.json', {pid: app.process().pid, title, logical: [800, 400]});
  const file = Bun.file(path.join(directory, 'host.png'));
  await waitForCondition(() => file.exists(), 90_000, 'Host capture timed out');
  return readHostCapture(app);
}

async function readHostCapture(app: ElectronApplication) {
  const png = await readFile(path.join(directory, 'host.png'));
  const {width, height} = await decodeInApp(app, png);
  return {width, height, sha256: digest(png)};
}

async function loadReference(folder: string) {
  const info: unknown = JSON.parse(await readFile(path.join(folder, 'report.json'), 'utf8'));
  const bytes = await readFile(path.join(folder, 'app-0.png'));
  return {info, bytes};
}

await mkdir(directory);
await launch(
  config,
  {launch: (options) => _electron.launch(options), createProfile: createIsolatedE2EEnvironment},
  async (app, home, trial) => {
    const report = await measure(app, home, trial, {
      lookup,
      save,
      loadReference,
      requestHostCapture,
      xtermVersion: xterm.version
    });
    console.log(JSON.stringify(report));
    if (report.control && !report.control.rejected) throw new Error('The raster oracle accepted a bitmap enlargement');
  }
);
