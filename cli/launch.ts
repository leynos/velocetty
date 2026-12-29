/**
 * @file Select and run the process that opens the application.
 * Ordinary macOS launches use Launch Services through /usr/bin/open.
 * Verbose launches and other platforms use direct execution. LaunchPorts
 * lets CLI tests exercise both paths without starting the application.
 */
import {execFile, type ChildProcess, type SpawnOptions} from 'node:child_process';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {promisify} from 'node:util';

import chalk from 'chalk';

import {ExpectedFailureError} from './errors';

type SpawnedChild = Pick<ChildProcess, 'unref'> &
  Readonly<{
    stdout: Readable | null;
    stderr: Readable | null;
    once: (event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  }>;

/** Ports used by the launcher so its command boundary can be tested without starting an app. */
export type ExecFileResult = Readonly<{stdout: string; stderr: string}>;

export type ExecuteFileRequest = Readonly<{
  file: string;
  args: string[];
  options: {env: NodeJS.ProcessEnv};
}>;

type SpawnRequest = Readonly<{command: string; args: string[]; options: SpawnOptions}>;

type MacOpenRequest = Readonly<{
  platform: NodeJS.Platform;
  isVerbose: boolean;
  paths: readonly string[];
}>;

export type LaunchPorts = Readonly<{
  executeFile: (request: ExecuteFileRequest) => Promise<ExecFileResult>;
  spawn: (request: SpawnRequest) => SpawnedChild;
  executablePath: string;
  log: (output: string) => void;
  error: (output: string) => void;
}>;

export type LaunchFlags = Readonly<{verbose: boolean; positional: string[]}>;

export type LaunchInputs = Readonly<{
  cwd: string;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
}>;

type LaunchPathInputs = Pick<LaunchInputs, 'cwd' | 'exists'> & Pick<LaunchFlags, 'positional'>;

export type PreparedLaunchRequest = Readonly<{
  paths: string[];
  env: NodeJS.ProcessEnv;
}>;

const promisedExecFile = promisify(execFile);

/** Execute one program with literal arguments and UTF-8 output. */
export const executeFile = async ({file, args, options}: ExecuteFileRequest): Promise<ExecFileResult> => {
  const result = await promisedExecFile(file, args, {...options, encoding: 'utf8'});
  return {stdout: result.stdout, stderr: result.stderr};
};

/**
 * Use Launch Services for ordinary macOS launches and direct execution for
 * verbose launches, where child output needs to reach the terminal.
 *
 * @example
 * macOpenArguments({platform: 'darwin', isVerbose: false, paths: ['/a b']})
 * // ['-b', 'co.zeit.hyper', '/a b']
 * macOpenArguments({platform: 'darwin', isVerbose: true, paths: []}) // undefined
 */
export const macOpenArguments = ({platform, isVerbose, paths}: MacOpenRequest) =>
  platform === 'darwin' && !isVerbose ? ['-b', 'co.zeit.hyper', ...paths] : undefined;

/** Resolve paths and prepare the child environment from explicit invocation inputs. */
export const prepareLaunchRequest = (flags: LaunchFlags, inputs: LaunchInputs): PreparedLaunchRequest => ({
  paths: resolveExistingPaths({positional: flags.positional, cwd: inputs.cwd, exists: inputs.exists}),
  env: buildLaunchEnv(flags.verbose, inputs.env)
});

/** Resolve positional arguments without consulting the process or filesystem globals. */
export const resolveExistingPaths = ({positional, cwd, exists}: LaunchPathInputs): string[] =>
  positional.map((arg) => {
    const resolvedPath = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg);
    if (!exists(resolvedPath)) {
      throw new ExpectedFailureError(chalk.red(`Error! Directory or file does not exist: ${resolvedPath}`));
    }
    return resolvedPath;
  });

/** Build the app's child environment from the caller-supplied environment. */
export const buildLaunchEnv = (isVerbose: boolean, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const env = Object.assign({}, source, {
    // this will signal Hyper that it was spawned from this module
    HYPER_CLI: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1'
  });

  delete env.ELECTRON_RUN_AS_NODE;

  if (isVerbose) {
    env.ELECTRON_ENABLE_LOGGING = '1';
  }
  return env;
};

export type LaunchRequest = Readonly<{
  platform: NodeJS.Platform;
  isVerbose: boolean;
  paths: string[];
  env: NodeJS.ProcessEnv;
  ports: LaunchPorts;
}>;

/** Run the selected launcher with already-resolved paths and explicit process ports. */
export const launchApplication = async ({platform, isVerbose, paths, env, ports}: LaunchRequest): Promise<void> => {
  const openArguments = macOpenArguments({platform, isVerbose, paths});
  if (openArguments) {
    await ports.executeFile({file: '/usr/bin/open', args: openArguments, options: {env}});
    return;
  }

  const options: SpawnOptions = {detached: true, env};
  if (!isVerbose) options.stdio = 'ignore';
  const child = ports.spawn({command: ports.executablePath, args: paths, options});
  if (!isVerbose) {
    child.unref();
    return;
  }

  child.stdout?.on('data', (data: Buffer) => ports.log(data.toString('utf8')));
  child.stderr?.on('data', (data: Buffer) => ports.error(data.toString('utf8')));
  await new Promise<void>((resolve, reject) =>
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Verbose launch exited ${signal ? `from ${signal}` : `with code ${code}`}`));
      }
    })
  );
};
