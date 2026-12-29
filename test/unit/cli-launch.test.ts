/** @file Verify launch selection, argument boundaries and failures without opening the app. */
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {main} from '../../cli/main';
import {PassThrough} from 'node:stream';
import type {SpawnOptions} from 'node:child_process';
import fc from 'fast-check';
import {expect, test} from 'bun:test';

import {executeFile, launchApplication, macOpenArguments, type LaunchPorts} from '../../cli/launch';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const paths = ['/Users/a b', '/tmp/a,b', '/tmp/it\'s "quoted"', '/tmp/$name & notes'];
const environment = {HYPER_CLI: '1'};

function childProcessDouble() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let wasUnreferenced = false;
  let exitListener: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
  const child = {
    stdout,
    stderr,
    unref: () => {
      wasUnreferenced = true;
    },
    once: (_event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => {
      exitListener = listener;
    },
    exit: (code: number | null = 0, signal: NodeJS.Signals | null = null) => exitListener?.(code, signal)
  };
  return {child, stdout, stderr, wasUnreferenced: () => wasUnreferenced};
}

const launchPorts = (overrides: Partial<LaunchPorts> = {}): LaunchPorts => ({
  executeFile: async () => ({stdout: '', stderr: ''}),
  spawn: () => childProcessDouble().child,
  executablePath: process.execPath,
  log: () => {},
  error: () => {},
  ...overrides
});

test('ordinary macOS launch calls open with separate literal path arguments', async () => {
  const calls: Array<{file: string; args: string[]; options: {env: NodeJS.ProcessEnv}}> = [];
  let spawnCalls = 0;
  const ports = launchPorts({
    executeFile: async (file, args, options) => {
      calls.push({file, args, options});
      return {stdout: '', stderr: ''};
    },
    spawn: () => {
      spawnCalls++;
      throw new Error('ordinary macOS launch must use open');
    }
  });

  await launchApplication({platform: 'darwin', isVerbose: false, paths, env: environment, ports});

  expect(calls).toEqual([
    {file: '/usr/bin/open', args: ['-b', 'co.zeit.hyper', ...paths], options: {env: environment}}
  ]);
  expect(spawnCalls).toBe(0);
});

test('the production execFile adapter preserves shell metacharacters as child arguments', async () => {
  const source = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
  const result = await executeFile(process.execPath, ['-e', source, ...paths], {env: process.env});

  expect(result.stdout).toBe(JSON.stringify(paths));
  expect(result.stderr).toBe('');
  await expect(executeFile(process.execPath, ['-e', 'process.exit(17)'], {env: process.env})).rejects.toBeDefined();
});

const expectLaunchRejection = (ports: LaunchPorts, isVerbose: boolean, failure: Error) =>
  expect(launchApplication({platform: 'darwin', isVerbose, paths, env: environment, ports})).rejects.toBe(failure);

const generatedPathArrays = fc.array(fc.string(), {maxLength: 12});

const assertGeneratedPathsArePreserved = async (generatedPaths: string[]) => {
  const calls: Array<{file: string; args: string[]; options: {env: NodeJS.ProcessEnv}}> = [];
  const ports = launchPorts({
    executeFile: async (file, args, options) => {
      calls.push({file, args, options});
      return {stdout: '', stderr: ''};
    }
  });

  expect(macOpenArguments('darwin', false, generatedPaths)).toEqual(['-b', 'co.zeit.hyper', ...generatedPaths]);
  await launchApplication({platform: 'darwin', isVerbose: false, paths: generatedPaths, env: environment, ports});
  expect(calls).toEqual([
    {file: '/usr/bin/open', args: ['-b', 'co.zeit.hyper', ...generatedPaths], options: {env: environment}}
  ]);
  expect(Object.hasOwn(calls[0]?.options ?? {}, 'shell')).toBe(false);
};

test('generated macOS path arrays remain unchanged through Launch Services arguments', async () => {
  await fc.assert(fc.asyncProperty(generatedPathArrays, assertGeneratedPathsArePreserved), {
    numRuns: fastCheckRunCount()
  });
});

test('non-verbose non-macOS launch detaches, ignores stdio and unreferences the child', async () => {
  const child = childProcessDouble();
  const spawned: Array<{command: string; args: string[]; options: SpawnOptions}> = [];
  const ports = launchPorts({
    spawn: (command, args, options) => {
      spawned.push({command, args, options});
      return child.child;
    }
  });

  await launchApplication({platform: 'linux', isVerbose: false, paths, env: environment, ports});

  expect(spawned).toEqual([
    {command: process.execPath, args: paths, options: {detached: true, env: environment, stdio: 'ignore'}}
  ]);
  expect(child.wasUnreferenced()).toBe(true);
});

test('verbose macOS launch uses direct execution and streams both child outputs', async () => {
  const child = childProcessDouble();
  const spawned: Array<{command: string; args: string[]; options: SpawnOptions}> = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  let execFileCalls = 0;
  const ports = launchPorts({
    executeFile: async () => {
      execFileCalls++;
      return {stdout: '', stderr: ''};
    },
    spawn: (command, args, options) => {
      spawned.push({command, args, options});
      return child.child;
    },
    log: (output) => stdout.push(output),
    error: (output) => stderr.push(output)
  });

  const running = launchApplication({platform: 'darwin', isVerbose: true, paths, env: environment, ports});
  child.stdout.write('child stdout');
  child.stderr.write('child stderr');
  child.child.exit();
  await running;

  expect(execFileCalls).toBe(0);
  expect(spawned).toEqual([{command: process.execPath, args: paths, options: {detached: true, env: environment}}]);
  expect(stdout).toEqual(['child stdout']);
  expect(stderr).toEqual(['child stderr']);
});

test('execFile rejection reaches the launch caller', async () => {
  const failure = new Error('open failed');
  const ports = launchPorts({
    executeFile: async () => {
      throw failure;
    }
  });

  await expectLaunchRejection(ports, false, failure);
});

test('a synchronous verbose spawn failure reaches the launch caller', async () => {
  const failure = new Error('spawn failed');
  const ports = launchPorts({
    spawn: () => {
      throw failure;
    }
  });

  await expectLaunchRejection(ports, true, failure);
});

test('a non-zero verbose child exit is reported as a launch failure', async () => {
  const child = childProcessDouble();
  const ports = launchPorts({spawn: () => child.child});

  const running = launchApplication({platform: 'darwin', isVerbose: true, paths, env: environment, ports});
  child.child.exit(7);

  await expect(running).rejects.toThrow('Verbose launch exited with code 7');
});

test('Launch Services argument selection excludes verbose and other platform launches', () => {
  expect(macOpenArguments('darwin', false, paths)).toEqual(['-b', 'co.zeit.hyper', ...paths]);
  expect(macOpenArguments('darwin', false, [])).toEqual(['-b', 'co.zeit.hyper']);
  expect(macOpenArguments('darwin', true, ['/a'])).toBeUndefined();
  expect(macOpenArguments('linux', false, ['/a'])).toBeUndefined();
  expect(macOpenArguments('win32', false, [])).toBeUndefined();
});

test('the CLI parser passes resolved literal directories to Launch Services', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cli-launch-'));
  try {
    const directories = ['space here', 'a,b', "a'b", '$literal'].map((name) => path.join(root, name));
    for (const directory of directories) mkdirSync(directory);
    const calls: string[][] = [];
    const ports = launchPorts({
      executeFile: async (file, args) => {
        calls.push([file, ...args]);
        return {stdout: '', stderr: ''};
      }
    });
    await main({argv: ['bun', 'hyper', ...directories], launcher: {platform: 'darwin', ports}});
    expect(calls).toEqual([['/usr/bin/open', '-b', 'co.zeit.hyper', ...directories]]);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('the verbose CLI forwards both output streams and rejects a failing exit', async () => {
  const {child, stdout, stderr} = childProcessDouble();
  const messages: string[] = [];
  const ports = launchPorts({
    spawn: () => child,
    log: (text) => messages.push('out ' + text),
    error: (text) => messages.push('err ' + text)
  });
  const launched = main({argv: ['bun', 'hyper', '--verbose', '.'], launcher: {platform: 'darwin', ports}});
  stdout.write('ready');
  stderr.write('failure');
  child.exit(2);
  await expect(launched).rejects.toThrow();
  expect(messages).toEqual(['out ready', 'err failure']);
});
