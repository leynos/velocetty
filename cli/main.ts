/** @file Compose one parsed CLI invocation with its launch request. */
// This is a CLI tool, using console is OK
/* eslint no-console: 0 */
import {spawn} from 'node:child_process';
import {statSync} from 'node:fs';

import {ExpectedFailureError} from './errors';
import got from 'got';
import open from 'open';
import {version} from '../app/package.json';
import * as plugins from './api';
import {commandOutput} from './command-output';
import {dispatchCommand, type CommandPorts, type CommandResult} from './plugin-command';
import {searchPlugins} from './plugin-search';
import {parseLaunchFlags} from './commands';
import {executeFile, launchApplication, type LaunchPorts} from './launch';

import {prepareLaunchRequest, type LaunchInputs} from './launch-policy';

/** Distinguish missing launch paths from paths that cannot be inspected. */
const inspectLaunchPath: LaunchInputs['inspect'] = (candidate) => {
  try {
    return statSync(candidate, {throwIfNoEntry: false}) ? 'present' : 'absent';
  } catch {
    return 'inaccessible';
  }
};

const commandPorts: CommandPorts = {
  plugins,
  version,
  output: commandOutput,
  search: searchPlugins(async (url) => {
    const response = await got(url);
    return response.body;
  }),
  openDocs: async (name) => {
    await open(`http://ghub.io/${name}`, {wait: false});
  }
};

type Invocation = Readonly<{
  argv: string[];
  commands?: CommandPorts;
  launchInputs: LaunchInputs;
  launcher: Readonly<{platform: NodeJS.Platform; ports: LaunchPorts}>;
}>;

/** Run one invocation. Example: main({argv, launchInputs, launcher}) opens its paths. */
export const main = async ({
  argv,
  launchInputs,
  launcher,
  commands = commandPorts
}: Invocation): Promise<CommandResult | undefined> => {
  const {flags, command} = parseLaunchFlags(argv);
  if (command) return dispatchCommand(command, commands);

  const request = prepareLaunchRequest(flags, launchInputs);
  await launchApplication({...launcher, ...request, isVerbose: flags.verbose});
};

/** Print an invocation failure and give the process a failing exit status. */
const reportFailure = (error: unknown): void => {
  if (error instanceof ExpectedFailureError) {
    console.error(error.message);
  } else if (error instanceof Error) {
    console.error(error.stack || error);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
};

/** Example: a failed search overrides a previous successful exit status. */
export function applyCommandStatus(result: CommandResult | undefined, target: Pick<NodeJS.Process, 'exitCode'>) {
  if (result === 'failure') {
    target.exitCode = 1;
    return;
  }
  target.exitCode ??= 0;
}

// esbuild emits this entrypoint as CommonJS, which cannot express top-level
// `await`, while the lint profile requires top-level promise chains to be
// awaited. A synchronous wrapper satisfies both.
/** Invoke the CLI using the process and filesystem ports at its composition root. */
export const run = (): void => {
  const invocation: Invocation = {
    argv: process.argv,
    launchInputs: {
      cwd: process.cwd(),
      env: process.env,
      inspect: inspectLaunchPath
    },
    launcher: {
      platform: process.platform,
      ports: {
        executeFile,
        spawn: ({command, args, options}) => spawn(command, args, options),
        executablePath: process.execPath,
        log: (output) => console.log(output),
        error: (output) => console.error(output)
      }
    }
  };

  try {
    main(invocation).then((result) => applyCommandStatus(result, process), reportFailure);
  } catch (error) {
    reportFailure(error);
  }
};
