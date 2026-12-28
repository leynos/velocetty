/** @file Linux desktop and CLI contracts for choosing Ozone before Electron runs. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {stageLinuxLauncher} from '../../bin/cp-snapshot.mjs';
import {candidateSocket, displayArguments} from '../../build/linux/hyper-ozone.mjs';
import {guiExecutable, partitionDisplayFlags} from '../../cli/linux-launch';

const wsl = {WSL_DISTRO_NAME: 'Test', XDG_RUNTIME_DIR: '/run/user/123', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0'};
const literal = 'a folder $(echo nope) *';
const linux = test.skipIf(process.platform !== 'linux');

linux('only a local WSLg session with a resolvable socket is eligible', () => {
  expect(candidateSocket(wsl, [])).toBe('/run/user/123/wayland-0');
  expect(candidateSocket({...wsl, WAYLAND_DISPLAY: '/absolute', DISPLAY: ''}, [])).toBe('/absolute');
  for (const change of [
    {WSL_DISTRO_NAME: ''},
    {WAYLAND_DISPLAY: ''},
    {XDG_RUNTIME_DIR: 'relative'},
    {ELECTRON_RUN_AS_NODE: '1'},
    {DISPLAY: ':99'},
    {DISPLAY: 'localhost:10'}
  ]) {
    expect(candidateSocket({...wsl, ...change}, [])).toBeUndefined();
  }
});

test('explicit flags take precedence and the CLI honours the literal argument separator', () => {
  for (const flag of ['--ozone-platform=x11', '--ozone-platform=wayland', '--ozone-platform=headless']) {
    const argv = ['hyper', 'cli.js', flag, literal, '--', flag];
    expect(candidateSocket(wsl, [flag])).toBeUndefined();
    expect(partitionDisplayFlags('linux', argv)).toEqual({
      command: ['hyper', 'cli.js', literal, '--', flag],
      display: [flag]
    });
    expect(partitionDisplayFlags('darwin', argv)).toEqual({command: argv, display: []});
  }
  for (const args of [['--headless'], ['--headless=new'], ['--ozone-platform', 'x11'], ['--', literal]]) {
    expect(candidateSocket(wsl, args)).toBeUndefined();
  }
});

linux('a listening socket adds one switch after positional arguments, a missing socket leaves them alone', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'ozone-'));
  const env = {...wsl, XDG_RUNTIME_DIR: directory};
  const server = createServer((socket) => socket.destroy());
  try {
    const args = [literal];
    expect(await displayArguments(env, args)).toEqual(args);
    server.listen(path.join(directory, wsl.WAYLAND_DISPLAY));
    await once(server, 'listening');
    expect(await displayArguments(env, args)).toEqual([literal, '--ozone-platform=wayland']);
    expect(await displayArguments(env, ['--help'])).toEqual(['--help', '--ozone-platform=wayland']);
    expect(args).toEqual([literal]);
  } finally {
    server.close();
    rmSync(directory, {force: true, recursive: true});
  }
});

linux('staging keeps the public desktop path and makes the CLI return through the same launcher', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hyper staging-'));
  const gui = path.join(directory, 'hyper');
  const runtime = path.join(directory, 'hyper-electron');
  try {
    const bin = path.join(directory, 'resources', 'bin');
    mkdirSync(bin, {recursive: true});
    writeFileSync(gui, '#!/bin/bash\nprintf "%s\\n" "$@"\n', {mode: 0o755});
    copyFileSync(new URL('../../build/linux/hyper-launch', import.meta.url), path.join(bin, 'hyper-launch'));
    copyFileSync(new URL('../../build/linux/hyper', import.meta.url), path.join(bin, 'hyper'));
    const cli = path.join(directory, 'symlink to CLI');
    symlinkSync(path.join(bin, 'hyper'), cli);
    stageLinuxLauncher(directory);
    const args = [literal, '--user-data-dir=test', '--ozone-platform=x11'];
    const invoke = (file: string, env: NodeJS.ProcessEnv) =>
      execFileSync(file, args, {env, encoding: 'utf8'}).trimEnd().split('\n');
    expect(invoke(gui, {})).toEqual(args);
    expect(invoke(gui, wsl)).toEqual([path.join(bin, 'hyper-start.mjs'), ...args]);
    expect(invoke(cli, wsl)).toEqual([path.join(bin, 'cli.js'), ...args]);
    expect(guiExecutable('linux', runtime)).toBe(gui);
    expect(guiExecutable('linux', '/usr/bin/electron')).toBe('/usr/bin/electron');
    expect(() => stageLinuxLauncher(directory)).toThrow('already staged');
  } finally {
    rmSync(directory, {force: true, recursive: true});
  }
});
