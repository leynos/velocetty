/**
 * @file Select the launch mechanism and resolve paths for cli/main.ts.
 * The process adapter in launch.ts receives only validated paths and a
 * child environment derived from a single invocation.
 */
import path from 'node:path';
import {ExpectedFailureError} from './errors';

type MacOpenRequest = Readonly<{
  platform: NodeJS.Platform;
  isVerbose: boolean;
  paths: readonly string[];
}>;

export type LaunchFlags = Readonly<{verbose: boolean; positional: string[]}>;

export type LaunchInputs = Readonly<{
  cwd: string;
  env: NodeJS.ProcessEnv;
  inspect: (path: string) => 'present' | 'absent' | 'inaccessible';
}>;

type LaunchPathInputs = Pick<LaunchInputs, 'cwd' | 'inspect'> & Pick<LaunchFlags, 'positional'>;

export type PreparedLaunchRequest = Readonly<{
  paths: string[];
  env: NodeJS.ProcessEnv;
}>;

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
  paths: resolveExistingPaths({positional: flags.positional, cwd: inputs.cwd, inspect: inputs.inspect}),
  env: buildLaunchEnv(flags.verbose, inputs.env)
});

/** Resolve positional arguments without consulting the process or filesystem globals. */
export const resolveExistingPaths = ({positional, cwd, inspect}: LaunchPathInputs): string[] =>
  positional.map((arg) => {
    const resolvedPath = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg);
    const result = inspect(resolvedPath);
    if (result === 'absent') {
      throw new ExpectedFailureError(`Error! Directory or file does not exist: ${resolvedPath}`);
    }
    if (result === 'inaccessible') {
      throw new ExpectedFailureError(`Error! Directory or file could not be read: ${resolvedPath}`);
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
