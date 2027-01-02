/** @file Compose an injected CLI invocation and keep process access in run(). */
// This is a CLI tool, using console is OK
/* eslint no-console: 0 */
import {spawn} from 'node:child_process';
import {statSync} from 'node:fs';

import {ExpectedFailureError} from './errors';
import {version} from '../app/package.json';
import {commandOutput} from './command-output';
import {dispatchCommand, type CommandPorts, type CommandResult} from './plugin-command';
import {searchPlugins} from './plugin-search';
import {createLaunchParser, parseLaunchFlags, type LaunchParser, type UsageRequest} from './commands';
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

export type Invocation = Readonly<{
  argv: string[];
  commands: CommandPorts;
  launchInputs: LaunchInputs;
  launcher: Readonly<{platform: NodeJS.Platform; ports: LaunchPorts}>;
  parser: LaunchParser;
  reportUsage: (request: UsageRequest, showHelp: () => void) => void;
  setExitCode: (code: number) => void;
}>;

/** Run one invocation. Example: main({argv, parser, commands, launchInputs, launcher}) opens paths. */
export const main = async ({
  argv,
  commands,
  launchInputs,
  launcher,
  parser,
  reportUsage,
  setExitCode
}: Invocation): Promise<CommandResult | undefined> => {
  const parsed = parseLaunchFlags(argv, parser);
  if (parsed.kind === 'usage') {
    reportUsage(parsed.request, () => parser.showHelp());
    setExitCode(0);
    return undefined;
  }
  if (parsed.command) return dispatchCommand(parsed.command, commands);

  const request = prepareLaunchRequest(parsed.flags, launchInputs);
  await launchApplication({...launcher, ...request, isVerbose: parsed.flags.verbose});
};

/** Print an invocation failure and give the process a failing exit status. */
const reportFailure = (error: unknown): void => {
  if (error instanceof ExpectedFailureError) {
    commandOutput.reportError(error.message);
  } else if (error instanceof Error) {
    commandOutput.reportError(error.stack || error.message);
  } else {
    commandOutput.reportError(String(error));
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
// awaited. This wrapper keeps process access at the composition boundary.
/** Invoke the CLI using process and filesystem ports at its composition root. */
export const run = (): void => {
  const parser = createLaunchParser();
  const invocation: Omit<Invocation, 'commands'> = {
    argv: process.argv,
    parser,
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
    },
    reportUsage: (request, showHelp) => {
      if (request.kind === 'unknown-option') {
        console.log(`The option "${request.option}" is unknown.`);
      }
      showHelp();
    },
    setExitCode: (code) => {
      process.exitCode = code;
    }
  };

  const invoke = async (): Promise<CommandResult | undefined> => {
    const [{default: got}, {default: open}, plugins] = await Promise.all([
      import('got'),
      import('open'),
      import('./api')
    ]);
    const commands: CommandPorts = {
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
    return main({...invocation, commands});
  };

  void invoke().then((result) => applyCommandStatus(result, process), reportFailure);
};
