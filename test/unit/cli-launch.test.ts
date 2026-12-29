/** @file Verify launch selection, argument boundaries and failures without opening the app. */
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import type {SpawnOptions} from 'node:child_process';

import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {createLaunchParser, parseLaunchFlags} from '../../cli/commands';
import {macOpenArguments, type LaunchInputs} from '../../cli/launch-policy';
import {applyCommandStatus, main as composeMain, type Invocation} from '../../cli/main';
import {commandFixture} from '../testUtils/cli-commands';
import {executeFile, launchApplication, type LaunchPorts} from '../../cli/launch';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const paths = ['/Users/a b', '/tmp/a,b', '/tmp/it\'s "quoted"', '/tmp/$name & notes'];
const environment = {HYPER_CLI: '1'};

const launchInputs = (overrides: Partial<LaunchInputs> = {}): LaunchInputs => ({
  cwd: '/launch-root',
  env: environment,
  inspect: () => 'present',
  ...overrides
});

function childProcessDouble() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let wasUnreferenced = false;
  // ChildProcess emits positional exit arguments and an unhandled error throws.
  // oxlint-disable-next-line unicorn/prefer-event-target
  const events = new EventEmitter();
  const child = {
    stdout,
    stderr,
    unref: () => {
      wasUnreferenced = true;
    },
    once: events.once.bind(events),
    fail: (error: Error) => events.emit('error', error),
    exit: (code: number | null = 0, signal: NodeJS.Signals | null = null) => events.emit('exit', code, signal)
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

const main = (options: Pick<Invocation, 'argv'> & Partial<Omit<Invocation, 'argv'>>) =>
  composeMain({
    argv: options.argv,
    commands: options.commands ?? commandFixture().ports,
    launchInputs: options.launchInputs ?? launchInputs(),
    launcher: options.launcher ?? {platform: 'darwin', ports: launchPorts()},
    parser: options.parser ?? createLaunchParser(),
    reportUsage: options.reportUsage ?? (() => {}),
    setExitCode: options.setExitCode ?? (() => {})
  });

test('ordinary macOS launch calls open with separate literal path arguments', async () => {
  const calls: Array<{file: string; args: string[]; options: {env: NodeJS.ProcessEnv}}> = [];
  let spawnCalls = 0;
  const ports = launchPorts({
    executeFile: async ({file, args, options}) => {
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
  const result = await executeFile({
    file: process.execPath,
    args: ['-e', source, ...paths],
    options: {env: process.env}
  });

  expect(result.stdout).toBe(JSON.stringify(paths));
  expect(result.stderr).toBe('');
  await expect(
    executeFile({file: process.execPath, args: ['-e', 'process.exit(17)'], options: {env: process.env}})
  ).rejects.toBeDefined();
});

const expectLaunchRejection = (ports: LaunchPorts, isVerbose: boolean, failure: Error) =>
  expect(launchApplication({platform: 'darwin', isVerbose, paths, env: environment, ports})).rejects.toBe(failure);

const generatedPathArrays = fc.array(fc.string(), {maxLength: 12});

const assertGeneratedPathsArePreserved = async (generatedPaths: string[]) => {
  const calls: Array<{file: string; args: string[]; options: {env: NodeJS.ProcessEnv}}> = [];
  const ports = launchPorts({
    executeFile: async ({file, args, options}) => {
      calls.push({file, args, options});
      return {stdout: '', stderr: ''};
    }
  });

  expect(macOpenArguments({platform: 'darwin', isVerbose: false, paths: generatedPaths})).toEqual([
    '-b',
    'co.zeit.hyper',
    ...generatedPaths
  ]);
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
    spawn: ({command, args, options}) => {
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
    spawn: ({command, args, options}) => {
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
  expect(macOpenArguments({platform: 'darwin', isVerbose: false, paths})).toEqual(['-b', 'co.zeit.hyper', ...paths]);
  expect(macOpenArguments({platform: 'darwin', isVerbose: false, paths: []})).toEqual(['-b', 'co.zeit.hyper']);
  expect(macOpenArguments({platform: 'darwin', isVerbose: true, paths: ['/a']})).toBeUndefined();
  expect(macOpenArguments({platform: 'linux', isVerbose: false, paths: ['/a']})).toBeUndefined();
  expect(macOpenArguments({platform: 'win32', isVerbose: false, paths: []})).toBeUndefined();
});

test('the CLI parser passes resolved literal directories to Launch Services', async () => {
  const cwd = '/synthetic/cli-root';
  const names = ['space here', 'a,b', "a'b", '$literal'];
  const directories = names.map((name) => path.resolve(cwd, name));
  const checked: string[] = [];
  const calls: string[][] = [];
  const ports = launchPorts({
    executeFile: async ({file, args}) => {
      calls.push([file, ...args]);
      return {stdout: '', stderr: ''};
    }
  });

  await main({
    argv: ['bun', 'hyper', ...names],
    launchInputs: launchInputs({
      cwd,
      inspect: (candidate) => {
        checked.push(candidate);
        return 'present';
      }
    }),
    launcher: {platform: 'darwin', ports}
  });

  expect(checked).toEqual(directories);
  expect(calls).toEqual([['/usr/bin/open', '-b', 'co.zeit.hyper', ...directories]]);
});

test('usage output and exit status are supplied through the invocation ports', async () => {
  const requests: string[] = [];
  const exitCodes: number[] = [];
  const result = await main({
    argv: ['bun', 'hyper', '--unknown'],
    reportUsage: (request) => requests.push(request.kind === 'unknown-option' ? request.option : request.kind),
    setExitCode: (code) => exitCodes.push(code)
  });

  expect(result).toBeUndefined();
  expect(requests).toEqual(['--unknown']);
  expect(exitCodes).toEqual([0]);
});

test('main uses the parser supplied by the invocation', async () => {
  const parser = createLaunchParser();
  const parsedArguments: string[][] = [];
  const parse = parser.parse.bind(parser);
  parser.parse = (argv, options) => {
    parsedArguments.push([...argv]);
    return parse(argv, options);
  };

  const result = await main({argv: ['bun', 'hyper', 'version'], parser});

  expect(result).toBe('success');
  expect(parsedArguments).toEqual([['bun', 'hyper', 'version']]);
});

test('launch path and environment come from the invocation ports', async () => {
  const child = childProcessDouble();
  const checked: string[] = [];
  const received: SpawnOptions[] = [];
  const launched = main({
    argv: ['bun', 'hyper', '--verbose', 'nested'],
    launchInputs: launchInputs({
      cwd: '/injected/work',
      env: {CUSTOM_VALUE: 'caller', ELECTRON_RUN_AS_NODE: '1'},
      inspect: (candidate) => {
        checked.push(candidate);
        return 'present';
      }
    }),
    launcher: {
      platform: 'linux',
      ports: launchPorts({
        spawn: ({options}) => {
          received.push(options);
          return child.child;
        }
      })
    }
  });
  child.child.exit();
  await launched;

  expect(checked).toEqual([path.resolve('/injected/work', 'nested')]);
  expect(received[0]?.env).toEqual({
    CUSTOM_VALUE: 'caller',
    HYPER_CLI: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    ELECTRON_ENABLE_LOGGING: '1'
  });
});

test('a missing launch path reports the injected absolute path', async () => {
  const checked: string[] = [];
  const inputs = launchInputs({
    cwd: '/injected/work',
    inspect: (candidate) => {
      checked.push(candidate);
      return 'absent';
    }
  });
  const ports = launchPorts();

  await expect(
    main({
      argv: ['bun', 'hyper', 'missing'],
      launchInputs: inputs,
      launcher: {platform: 'darwin', ports}
    })
  ).rejects.toThrow('Error! Directory or file does not exist: ' + path.resolve('/injected/work', 'missing'));
  expect(checked).toEqual([path.resolve('/injected/work', 'missing')]);
});

test('each invocation independently selects a command or launch', async () => {
  const {ports, events} = commandFixture();
  const priorCommand = main({
    commands: ports,
    argv: ['bun', 'hyper', 'version'],
    launchInputs: launchInputs(),
    launcher: {platform: 'darwin', ports: launchPorts()}
  });
  expect(parseLaunchFlags(['bun', 'hyper', 'version'], createLaunchParser())).toMatchObject({
    kind: 'invocation',
    command: {name: 'version'}
  });
  expect(parseLaunchFlags(['bun', 'hyper', 'nested'], createLaunchParser())).toEqual({
    kind: 'invocation',
    flags: {verbose: false, positional: ['nested']}
  });

  const opened: string[][] = [];
  const nextInvocation = main({
    argv: ['bun', 'hyper', 'nested'],
    launchInputs: launchInputs({cwd: '/second/invocation'}),
    launcher: {
      platform: 'darwin',
      ports: launchPorts({
        executeFile: async ({file, args}) => {
          opened.push([file, ...args]);
          return {stdout: '', stderr: ''};
        }
      })
    }
  });

  expect(await Promise.all([priorCommand, nextInvocation])).toEqual(['success', undefined]);
  expect(events).toEqual(['fixture']);
  expect(opened).toEqual([['/usr/bin/open', '-b', 'co.zeit.hyper', path.resolve('/second/invocation', 'nested')]]);
});

test('the verbose CLI forwards both output streams and rejects a failing exit', async () => {
  const {child, stdout, stderr} = childProcessDouble();
  const messages: string[] = [];
  const ports = launchPorts({
    spawn: () => child,
    log: (text) => messages.push(`out ${text}`),
    error: (text) => messages.push(`err ${text}`)
  });
  const launched = main({
    argv: ['bun', 'hyper', '--verbose', '.'],
    launchInputs: launchInputs(),
    launcher: {platform: 'darwin', ports}
  });
  stdout.write('ready');
  stderr.write('failure');
  child.exit(2);
  await expect(launched).rejects.toThrow();
  expect(messages).toEqual(['out ready', 'err failure']);
});

test('an inaccessible launch path is distinguished from a missing file', async () => {
  await expect(
    main({
      argv: ['bun', 'hyper', 'unreadable'],
      launchInputs: launchInputs({inspect: () => 'inaccessible'}),
      launcher: {platform: 'darwin', ports: launchPorts()}
    })
  ).rejects.toThrow('Directory or file could not be read: ' + path.resolve('/launch-root', 'unreadable'));
});

test('a verbose child error rejects even when spawn returns normally', async () => {
  const {child} = childProcessDouble();
  const failure = new Error('child unavailable');
  const running = launchApplication({
    platform: 'darwin',
    isVerbose: true,
    paths,
    env: environment,
    ports: launchPorts({spawn: () => child})
  });
  child.fail(failure);
  await expect(running).rejects.toBe(failure);
});

test('an empty search returns failure and sets a failing command status', async () => {
  const {ports} = commandFixture();
  const result = await main({
    argv: ['bun', 'hyper', 'search', 'missing'],
    commands: {
      ...ports,
      search: async () => [],
      output: {...ports.output, noResults: () => {}, searching: () => ({fail: () => {}, succeed: () => {}})}
    },
    launchInputs: launchInputs(),
    launcher: {platform: 'darwin', ports: launchPorts()}
  });
  expect(result).toBe('failure');
  const target = {exitCode: 0};
  applyCommandStatus(result, target);
  expect(target.exitCode).toBe(1);
  applyCommandStatus('success', target);
  expect(target.exitCode).toBe(1);
});
