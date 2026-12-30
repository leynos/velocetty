/** @file Linux desktop and CLI contracts for choosing Ozone before Electron runs. */
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';

import afterPack, {stageLinuxLauncher} from '../../bin/after-pack.mjs';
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

test('explicit flags take precedence and partitionDisplayFlags honours the literal argument separator', () => {
  for (const flag of ['--ozone-platform=x11', '--ozone-platform=wayland', '--ozone-platform=headless']) {
    const argv = ['hyper', 'cli.js', flag, literal, '--', flag];
    expect(candidateSocket(wsl, [flag])).toBeUndefined();
    expect(partitionDisplayFlags('linux', argv)).toEqual({
      command: ['hyper', 'cli.js', literal, '--', flag],
      display: [flag]
    });
    expect(partitionDisplayFlags('darwin', argv)).toEqual({command: argv, display: []});
  }
  for (const args of [['--headless'], ['--headless=new'], ['--ozone-platform', 'x11']]) {
    expect(candidateSocket(wsl, args)).toBeUndefined();
  }
  expect(candidateSocket(wsl, ['--', literal, '--ozone-platform=x11'])).toBe(
    path.join(wsl.XDG_RUNTIME_DIR, wsl.WAYLAND_DISPLAY)
  );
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
    expect(await resolveDisplayLaunch(env, [literal, '--', '--ozone-platform=x11'], options)).toEqual({
      args: [literal, '--ozone-platform=wayland', '--', '--ozone-platform=x11'],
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
    ['--headless']
  ]) {
    const untouched = await resolveDisplayLaunch(env, args, {
      canConnect: async () => {
        throw new Error('explicit launch should not probe sockets');
      }
    });
    expect(untouched).toEqual({args, env});
  }
  const literalSuffix = ['--', literal, '--ozone-platform=x11'];
  expect(await resolveDisplayLaunch(env, literalSuffix, {canConnect: async () => ({connected: true})})).toEqual({
    args: ['--ozone-platform=wayland', ...literalSuffix],
    env
  });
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

linux('staging keeps the public desktop path and makes the CLI return through the same launcher', async () => {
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
    // Unknown architecture skips snapshot copying without skipping the launcher.
    await afterPack({electronPlatformName: 'linux', appOutDir: directory});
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

linux('the CLI forwards explicit display flags and resolves same-named literal directories', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cli display-'));
  try {
    const preload = path.join(root, 'runtime.mjs');
    const runtime = path.join(root, 'hyper-electron');
    writeFileSync(preload, `Object.defineProperty(process, 'execPath', {value: ${JSON.stringify(runtime)}});`);
    writeFileSync(path.join(root, 'hyper'), '#!/bin/bash\nprintf "%s\\n" "$HYPER_CLI" "$ELECTRON_RUN_AS_NODE" "$@"\n', {
      mode: 0o755
    });
    const invoke = (...args: string[]) =>
      execFileSync(process.execPath, ['--preload', preload, path.resolve('cli/index.ts'), '--verbose', ...args], {
        cwd: root,
        env: {...wsl, HOME: root, ELECTRON_RUN_AS_NODE: '1'},
        encoding: 'utf8'
      })
        .trimEnd()
        .split('\n');
    for (const backend of ['x11', 'wayland', 'headless']) {
      const flag = '--ozone-platform=' + backend;
      const directory = path.join(root, flag);
      mkdirSync(directory);
      expect(invoke(flag)).toEqual(['1', '', flag]);
      expect(invoke('--', flag)).toEqual(['1', '', directory]);
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const displaySwitch = fc.constantFrom('--ozone-platform=wayland', '--ozone-platform=x11', '--ozone-platform=headless');
const argumentsList = fc.array(
  fc.string().map((text) => 'dir-' + text),
  {maxLength: 10}
);

test('display selection preserves argument order and the complete literal suffix', () => {
  fc.assert(
    fc.property(argumentsList, fc.array(displaySwitch, {minLength: 1}), argumentsList, (before, flags, after) => {
      const prefix = ['hyper', 'cli.js', ...before];
      const suffix = ['--', ...after, ...flags];
      const argv = [...prefix, ...flags, ...suffix];
      expect(partitionDisplayFlags('linux', argv)).toEqual({command: [...prefix, ...suffix], display: flags});
      expect(partitionDisplayFlags('win32', argv)).toEqual({command: argv, display: []});
    }),
    {seed: 455, numRuns: fastCheckRunCount()}
  );
});

test('an explicit backend never probes sockets and an automatic choice adds at most one flag', async () => {
  await fc.assert(
    fc.asyncProperty(argumentsList, displaySwitch, fc.boolean(), async (args, flag, connected) => {
      const probes: string[] = [];
      const canConnect = async (socket: string) => {
        probes.push(socket);
        return {connected};
      };
      const explicit = await resolveDisplayLaunch(wsl, [...args, flag], {canConnect});
      expect(explicit).toEqual({args: [...args, flag], env: wsl});
      expect(probes).toHaveLength(0);
      const automatic = await resolveDisplayLaunch(wsl, args, {canConnect});
      expect(automatic.args).toEqual(connected ? [...args, '--ozone-platform=wayland'] : args);
      expect(automatic.env).toEqual(wsl);
    }),
    {seed: 455, numRuns: fastCheckRunCount()}
  );
});

linux('the staged WSL launcher selects Wayland through the real Node helper and clears Node mode', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hyper staged-'));
  const server = createServer((socket) => socket.destroy());
  try {
    const bin = path.join(directory, 'resources', 'bin');
    mkdirSync(bin, {recursive: true});
    for (const file of ['hyper-launch', 'hyper-start.mjs', 'hyper-ozone.mjs']) {
      copyFileSync(path.join('build/linux', file), path.join(bin, file));
    }
    const gui = path.join(directory, 'hyper');
    // Electron runs the staged helper in Node mode. Use Node here because
    // hyper-start.mjs replaces that process with process.execve.
    writeFileSync(gui, '#!/bin/bash\nset -eu\n[[ "$ELECTRON_RUN_AS_NODE" == 1 ]]\nexec node "$@"\n', {mode: 0o755});
    stageLinuxLauncher(directory);
    const capture = path.join(directory, 'capture.cjs');
    writeFileSync(
      capture,
      'const {ELECTRON_RUN_AS_NODE, WAYLAND_DISPLAY, XDG_RUNTIME_DIR} = process.env;\n' +
        'console.log(JSON.stringify({ELECTRON_RUN_AS_NODE, WAYLAND_DISPLAY, XDG_RUNTIME_DIR, args: process.argv.slice(2)}));'
    );
    const env = {...wsl, PATH: process.env.PATH, XDG_RUNTIME_DIR: directory, WAYLAND_DISPLAY: 'wayland-fixture'};
    server.listen(path.join(directory, env.WAYLAND_DISPLAY));
    await once(server, 'listening');
    const output = execFileSync(gui, [capture, literal], {env, encoding: 'utf8', timeout: 5000});
    expect(JSON.parse(output)).toEqual({
      WAYLAND_DISPLAY: env.WAYLAND_DISPLAY,
      XDG_RUNTIME_DIR: directory,
      args: [literal, '--ozone-platform=wayland']
    });
    const suffix = ['--', literal, '--ozone-platform=x11'];
    const separatedOutput = execFileSync(gui, [capture, ...suffix], {env, encoding: 'utf8', timeout: 5000});
    expect(JSON.parse(separatedOutput)).toEqual({
      WAYLAND_DISPLAY: env.WAYLAND_DISPLAY,
      XDG_RUNTIME_DIR: directory,
      args: ['--ozone-platform=wayland', ...suffix]
    });
  } finally {
    server.close();
    rmSync(directory, {force: true, recursive: true});
  }
});
