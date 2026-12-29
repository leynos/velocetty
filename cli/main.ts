/** @file Compose one parsed CLI invocation with its launch request. */
// This is a CLI tool, using console is OK
/* eslint no-console: 0 */
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';

import {ExpectedFailureError} from './errors';
import {currentCommandPromise, parseLaunchFlags, resetCommandPromise} from './commands';
import {executeFile, launchApplication, prepareLaunchRequest, type LaunchInputs, type LaunchPorts} from './launch';

type Invocation = Readonly<{
  argv: string[];
  launchInputs: LaunchInputs;
  launcher: Readonly<{platform: NodeJS.Platform; ports: LaunchPorts}>;
}>;

/** Run one invocation. Example: main({argv, launchInputs, launcher}) opens its paths. */
export const main = ({argv, launchInputs, launcher}: Invocation): Promise<void> => {
  resetCommandPromise();
  const flags = parseLaunchFlags(argv);
  const commandPromise = currentCommandPromise();
  if (commandPromise) {
    return commandPromise;
  }

  const request = prepareLaunchRequest(flags, launchInputs);
  return launchApplication({...launcher, ...request, isVerbose: flags.verbose});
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
      exists: existsSync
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
    main(invocation).then(() => {
      process.exitCode ??= 0;
    }, reportFailure);
  } catch (error) {
    reportFailure(error);
  }
};
