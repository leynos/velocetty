/** @file Select and run the process used to open the application. */
import type {ChildProcess, SpawnOptions} from 'node:child_process';
import type {Readable} from 'node:stream';

type SpawnedChild = Pick<ChildProcess, 'unref'> &
  Readonly<{
    stdout: Readable | null;
    stderr: Readable | null;
    once: (event: 'exit', listener: () => void) => void;
  }>;

/** Ports used by the launcher so its command boundary can be tested without starting an app. */
export type LaunchPorts = Readonly<{
  executeFile: (file: string, args: string[], options: {env: NodeJS.ProcessEnv}) => Promise<void>;
  spawn: (command: string, args: string[], options: SpawnOptions) => SpawnedChild;
  executablePath: string;
  log: (output: string) => void;
  error: (output: string) => void;
}>;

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
  await new Promise<void>((resolve) => child.once('exit', resolve));
};
