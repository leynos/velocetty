/**
 * @file Select and run the process that opens the application.
 * Ordinary macOS launches use Launch Services through /usr/bin/open.
 * Verbose launches and other platforms use direct execution. LaunchPorts
 * lets CLI tests exercise both paths without starting the application.
 */
import {execFile, type ChildProcess, type SpawnOptions} from 'node:child_process';
import type {Readable} from 'node:stream';
import {promisify} from 'node:util';

type SpawnedChild = Pick<ChildProcess, 'unref'> &
  Readonly<{
    stdout: Readable | null;
    stderr: Readable | null;
    once: (event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  }>;

/** Ports used by the launcher so its command boundary can be tested without starting an app. */
export type ExecFileResult = Readonly<{stdout: string; stderr: string}>;

export type LaunchPorts = Readonly<{
  executeFile: (file: string, args: string[], options: {env: NodeJS.ProcessEnv}) => Promise<ExecFileResult>;
  spawn: (command: string, args: string[], options: SpawnOptions) => SpawnedChild;
  executablePath: string;
  log: (output: string) => void;
  error: (output: string) => void;
}>;

const promisedExecFile = promisify(execFile);

/** Execute one program with literal arguments and UTF-8 output. */
export const executeFile = async (
  file: string,
  args: string[],
  options: {env: NodeJS.ProcessEnv}
): Promise<ExecFileResult> => {
  const result = await promisedExecFile(file, args, {...options, encoding: 'utf8'});
  return {stdout: result.stdout, stderr: result.stderr};
};

/**
 * Use Launch Services for ordinary macOS launches and direct execution for
 * verbose launches, where child output needs to reach the terminal.
 *
 * @example
 * macOpenArguments('darwin', false, ['/a b']) // ['-b', 'co.zeit.hyper', '/a b']
 * macOpenArguments('darwin', true, []) // undefined
 */
export const macOpenArguments = (platform: NodeJS.Platform, isVerbose: boolean, paths: readonly string[]) =>
  platform === 'darwin' && !isVerbose ? ['-b', 'co.zeit.hyper', ...paths] : undefined;

export type LaunchRequest = Readonly<{
  platform: NodeJS.Platform;
  isVerbose: boolean;
  paths: string[];
  env: NodeJS.ProcessEnv;
  ports: LaunchPorts;
}>;

/** Run the selected launcher with already-resolved paths and explicit process ports. */
export const launchApplication = async ({platform, isVerbose, paths, env, ports}: LaunchRequest): Promise<void> => {
  const openArguments = macOpenArguments(platform, isVerbose, paths);
  if (openArguments) {
    await ports.executeFile('/usr/bin/open', openArguments, {env});
    return;
  }

  const options: SpawnOptions = {detached: true, env};
  if (!isVerbose) options.stdio = 'ignore';
  const child = ports.spawn(ports.executablePath, paths, options);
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
