/** @file Linux desktop and CLI contracts for choosing Ozone before Electron runs. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {stageLinuxLauncher} from '../../bin/cp-snapshot.mjs';
import {candidateSocket, resolveDisplayLaunch} from '../../build/linux/hyper-ozone.mjs';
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
    const options = {fallbackRuntimeDir: path.join(directory, 'wslg')};
    expect(await resolveDisplayLaunch(env, args, options)).toEqual({args, env, failure: 'ENOENT'});
    server.listen(path.join(directory, wsl.WAYLAND_DISPLAY));
    await once(server, 'listening');
    expect(await resolveDisplayLaunch(env, args, options)).toEqual({
      args: [literal, '--ozone-platform=wayland'],
      env
    });
    expect(await resolveDisplayLaunch(env, ['--help'], options)).toEqual({
      args: ['--help', '--ozone-platform=wayland'],
      env
    });
    expect(args).toEqual([literal]);
  } finally {
    server.close();
    rmSync(directory, {force: true, recursive: true});
  }
});

linux('default WSLg fallback preserves the terminal runtime directory', async () => {
  const fallbackRuntimeDir = '/mnt/wslg/runtime-dir';
  const env = {...wsl, XDG_RUNTIME_DIR: '/run/user/1000'};
  const args = [literal];
  const attempts: string[] = [];
  const launch = await resolveDisplayLaunch(env, args, {
    canConnect: async (socket: string) => {
      attempts.push(socket);
      return {connected: socket === path.join(fallbackRuntimeDir, 'wayland-0')};
    }
  });

  expect(attempts).toEqual(['/run/user/1000/wayland-0', '/mnt/wslg/runtime-dir/wayland-0']);
  expect(launch.args).toEqual([literal, '--ozone-platform=wayland']);
  expect(launch.env).toEqual({...env, WAYLAND_DISPLAY: path.join(fallbackRuntimeDir, 'wayland-0')});
  expect(env.XDG_RUNTIME_DIR).toBe('/run/user/1000');
  expect(args).toEqual([literal]);
});

linux('an inherited Wayland descriptor bypasses pathname selection', async () => {
  const env = {...wsl, WAYLAND_SOCKET: '4', XDG_RUNTIME_DIR: '/run/user/1000'};
  const args = [literal];
  const launch = await resolveDisplayLaunch(env, args, {
    canConnect: async () => {
      throw new Error('The inherited descriptor takes precedence');
    }
  });
  expect(launch).toEqual({args, env});
});

linux('missing or unusable WSLg sockets leave the launch environment and arguments unchanged', async () => {
  const env = {...wsl, XDG_RUNTIME_DIR: '/run/user/1000'};
  const args = [literal];
  const attempts: string[] = [];
  const launch = await resolveDisplayLaunch(env, args, {
    canConnect: async (socket: string) => {
      attempts.push(socket);
      return {connected: false, reason: 'timeout'};
    }
  });

  expect(attempts).toEqual(['/run/user/1000/wayland-0', '/mnt/wslg/runtime-dir/wayland-0']);
  expect(launch).toEqual({args, env, failure: 'timeout'});
  expect(launch.env).toBe(env);
});

linux('an explicit runtime override wins and explicit backend, X11 and headless choices are untouched', async () => {
  const runtimeDir = '/custom/wsl-runtime';
  const env = {...wsl, XDG_RUNTIME_DIR: runtimeDir};
  const attempts: string[] = [];
  const selected = await resolveDisplayLaunch(env, [literal], {
    canConnect: async (socket: string) => {
      attempts.push(socket);
      return {connected: socket === path.join(runtimeDir, 'wayland-0')};
    }
  });

  expect(attempts).toEqual([path.join(runtimeDir, 'wayland-0')]);
  expect(selected).toEqual({args: [literal, '--ozone-platform=wayland'], env});
  expect(selected.env).toBe(env);

  for (const args of [
    ['--ozone-platform=x11'],
    ['--ozone-platform=wayland'],
    ['--ozone-platform=headless'],
    ['--headless'],
    ['--', literal]
  ]) {
    const untouched = await resolveDisplayLaunch(env, args, {
      canConnect: async () => {
        throw new Error('explicit launch should not probe sockets');
      }
    });
    expect(untouched).toEqual({args, env});
  }
});

linux('remote X11 and non-default Wayland sockets never use the WSLg fallback', async () => {
  const cases = [
    {...wsl, DISPLAY: ':99'},
    {...wsl, WAYLAND_DISPLAY: ''},
    {...wsl, WAYLAND_DISPLAY: 'wayland-1'},
    {...wsl, WAYLAND_DISPLAY: '/custom/wayland.sock'}
  ];
  const attempts: string[] = [];
  for (const env of cases) {
    const launch = await resolveDisplayLaunch(env, [literal], {
      canConnect: async (socket: string) => {
        attempts.push(socket);
        return {connected: false, reason: 'timeout'};
      }
    });
    expect(launch.args).toEqual([literal]);
    expect(launch.env).toBe(env);
  }
  expect(attempts).not.toContain('/mnt/wslg/runtime-dir/wayland-0');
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

linux('the development runner passes the resolved socket and original runtime directory to electronmon', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'development-launch-'));
  try {
    for (const dir of ['bin', 'build/linux', 'node_modules/electronmon/bin']) {
      mkdirSync(path.join(root, dir), {recursive: true});
    }
    const runner = path.join(root, 'bin/run-app.mjs');
    copyFileSync(path.resolve('bin/run-app.mjs'), runner);
    // Exercise the real entry point without requiring a WSLg compositor in CI.
    writeFileSync(
      path.join(root, 'build/linux/hyper-ozone.mjs'),
      `import {resolveDisplayLaunch as resolve} from ${JSON.stringify(path.resolve('build/linux/hyper-ozone.mjs'))};
       export const resolveDisplayLaunch = (env, args) => resolve(env, args, {
         canConnect: async socket => ({connected: socket === '/mnt/wslg/runtime-dir/wayland-0'})
       });`
    );
    writeFileSync(
      path.join(root, 'node_modules/electronmon/bin/cli.js'),
      'console.log(JSON.stringify([process.env.WAYLAND_DISPLAY, process.env.XDG_RUNTIME_DIR, ...process.argv.slice(2)]));'
    );
    const output = execFileSync(process.execPath, [runner, literal], {env: wsl, encoding: 'utf8'});
    expect(JSON.parse(output)).toEqual([
      '/mnt/wslg/runtime-dir/wayland-0',
      wsl.XDG_RUNTIME_DIR,
      'dist/app',
      literal,
      '--ozone-platform=wayland'
    ]);
  } finally {
    rmSync(root, {force: true, recursive: true});
  }
});
