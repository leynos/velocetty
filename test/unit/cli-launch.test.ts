/** @file Verify launch command selection and child output without starting the app. */
import {PassThrough} from 'node:stream';
import type {SpawnOptions} from 'node:child_process';
import {expect, test} from 'bun:test';

import {launchApplication, macOpenArguments, type LaunchPorts} from '../../cli/launch';

const paths = ['/Users/a b', '/tmp/a,b', '/tmp/it\'s "quoted"', '/tmp/$name & notes'];
const environment = {HYPER_CLI: '1'};

function childProcessDouble() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let exitListener: (() => void) | undefined;
  const child = {
    stdout,
    stderr,
    unref: () => {},
    once: (_event: 'exit', listener: () => void) => {
      exitListener = listener;
    },
    exit: () => exitListener?.()
  };
  return {child, stdout, stderr};
}

test('ordinary macOS launch calls open with separate literal path arguments', async () => {
  const calls: Array<{file: string; args: string[]; options: {env: NodeJS.ProcessEnv}}> = [];
  let spawnCalls = 0;
  const ports: LaunchPorts = {
    executeFile: async (file, args, options) => {
      calls.push({file, args, options});
    },
    spawn: () => {
      spawnCalls++;
      throw new Error('ordinary macOS launch must use open');
    },
    executablePath: '/usr/bin/node',
    log: () => {},
    error: () => {}
  };

  await launchApplication({platform: 'darwin', isVerbose: false, paths, env: environment, ports});

  expect(calls).toEqual([
    {file: '/usr/bin/open', args: ['-b', 'co.zeit.hyper', ...paths], options: {env: environment}}
  ]);
  expect(spawnCalls).toBe(0);
});

test('verbose macOS launch uses direct execution and streams both child outputs', async () => {
  const process = childProcessDouble();
  const spawned: Array<{command: string; args: string[]; options: SpawnOptions}> = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  let execFileCalls = 0;
  const ports: LaunchPorts = {
    executeFile: async () => {
      execFileCalls++;
    },
    spawn: (command, args, options) => {
      spawned.push({command, args, options});
      return process.child;
    },
    executablePath: '/usr/bin/node',
    log: (output) => stdout.push(output),
    error: (output) => stderr.push(output)
  };

  const running = launchApplication({platform: 'darwin', isVerbose: true, paths, env: environment, ports});
  process.stdout.write('child stdout');
  process.stderr.write('child stderr');
  process.child.exit();
  await running;

  expect(execFileCalls).toBe(0);
  expect(spawned).toEqual([{command: '/usr/bin/node', args: paths, options: {detached: true, env: environment}}]);
  expect(stdout).toEqual(['child stdout']);
  expect(stderr).toEqual(['child stderr']);
});

test('Launch Services argument selection preserves resolved paths and excludes verbose mode', () => {
  expect(macOpenArguments('darwin', false, paths)).toEqual(['-b', 'co.zeit.hyper', ...paths]);
  expect(macOpenArguments('darwin', false, [])).toEqual(['-b', 'co.zeit.hyper']);
  expect(macOpenArguments('darwin', true, ['/a'])).toBeUndefined();
  expect(macOpenArguments('linux', false, ['/a'])).toBeUndefined();
  expect(macOpenArguments('win32', false, [])).toBeUndefined();
});
