/** @file Register the plugin and informational commands for the CLI parser. */
// This is a CLI tool, using console is OK
/* eslint no-console: 0 */
import args from 'args';
import chalk from 'chalk';
import _columnify from 'columnify';
import got from 'got';
import open from 'open';
import ora from 'ora';
import {z} from 'zod';

import {version} from '../app/package.json';

import * as api from './api';
import {ExpectedFailureError} from './errors';
import type {LaunchFlags} from './launch';

let commandPromise: Promise<void> | undefined;

/** Clear a prior command result before the next parser invocation. */
export const resetCommandPromise = (): void => {
  commandPromise = undefined;
};

/** Return the result recorded by the current parsed command, if any. */
export const currentCommandPromise = (): Promise<void> | undefined => commandPromise;

/**
 * Records that a command has handled this invocation.
 *
 * `main` returns as soon as any handler has recorded one, so a command that
 * finishes synchronously must still call this. Otherwise control falls through
 * to the default action, which treats the command name as a path to launch and
 * fails with it reported as a missing directory.
 */
const completeCommand = (): void => {
  commandPromise = Promise.resolve();
};

/**
 * Rejects a blank plugin name before it reaches npm or the filesystem.
 *
 * @param pluginName - The name typed on the command line.
 * @returns The trimmed name.
 * @throws {ExpectedFailureError} When the name is empty or whitespace only.
 */
const assertPluginName = (pluginName: string): string => {
  const normalizedPluginName = pluginName.trim();
  if (!normalizedPluginName) {
    throw new ExpectedFailureError(chalk.red('Plugin name is required'));
  }
  return normalizedPluginName;
};

/**
 * Refuses a configuration the command cannot safely read.
 *
 * An inaccessible path and an absent one fail differently on purpose: telling
 * the user the file is missing would send them to recreate one that is already
 * there, so each outcome names the remedy that matches it.
 *
 * @returns `true` when the configuration path is present and inspectable.
 */
const checkConfig = () => {
  // A permission or I/O fault is not absence: telling the user the file is
  // missing would send them to recreate one that is already there.
  if (api.configInspection === 'inaccessible') {
    throw new ExpectedFailureError(
      chalk.red(
        `Error! Config file could not be read: ${api.configPath}\n` +
          'Check that the file and its directory are readable, then retry.'
      )
    );
  }
  if (api.exists()) {
    return true;
  }
  throw new ExpectedFailureError(
    chalk.red(`Error! Config file not found: ${api.configPath}\nPlease launch Hyper and retry.`)
  );
};

const columnify = (data: {name: string; description: string}[]) => {
  const maxNameLength = Math.max(...data.map((entry) => entry.name.length), 0);
  const descriptionWidth = process.stdout.columns - maxNameLength - 1;
  return _columnify(data, {
    showHeaders: false,
    config: {
      description: {
        maxWidth: descriptionWidth
      },
      name: {
        dataTransform: (nameValue) => chalk.green(nameValue)
      }
    }
  }).replaceAll(/\s+$/gm, ''); // remove padding from the end of all lines
};

const npmPackageSchema = z.object({
  name: z.string(),
  description: z.string().optional().default('')
});
const npmSearchEntrySchema = z.object({package: npmPackageSchema});
const npmSearchResponseSchema = z.object({results: z.array(npmSearchEntrySchema)});

const parseNpmSearchResults = (body: string) => {
  const response = npmSearchResponseSchema.parse(JSON.parse(body));
  return response.results.map(({package: npmPackage}) => ({
    name: npmPackage.name,
    description: npmPackage.description
  }));
};

type PluginMutation = Readonly<{
  name: 'install' | 'uninstall';
  description: string;
  aliases: string[];
  action: (specifier: string) => Promise<void>;
  completion: 'installed' | 'uninstalled';
}>;

const registerPluginMutation = ({name, description, aliases, action, completion}: PluginMutation): void => {
  args.command(
    name,
    description,
    (_commandName, args_) => {
      checkConfig();
      const pluginName = assertPluginName(String(args_[0] ?? ''));
      const specifier = api.pluginSpecifier(pluginName);
      commandPromise = action(specifier)
        .then(() => console.log(chalk.green(`${pluginName} ${completion} successfully!`)))
        .catch((error) => console.error(chalk.red(error)));
    },
    aliases
  );
};

registerPluginMutation({
  name: 'install',
  description: 'Install a plugin',
  aliases: ['i'],
  action: api.install,
  completion: 'installed'
});

registerPluginMutation({
  name: 'uninstall',
  description: 'Uninstall a plugin',
  aliases: ['u', 'rm', 'remove'],
  action: api.uninstall,
  completion: 'uninstalled'
});

args.command(
  'list',
  'List installed plugins',
  () => {
    checkConfig();
    const plugins = api.list();

    if (plugins) {
      console.log(plugins);
    } else {
      console.log(chalk.red(`No plugins installed yet.`));
    }
    completeCommand();
  },
  ['ls']
);

const lsRemote = (pattern?: string) => {
  // note that no errors are caught by this function
  const URL = `https://api.npms.io/v2/search?q=${
    (pattern && `${pattern}+`) || ''
  }keywords:hyper-plugin,hyper-theme&size=250`;
  return got(URL).then(({body}) => parseNpmSearchResults(body));
};

args.command(
  'search',
  'Search for plugins on npm',
  (_name, args_) => {
    const spinner = ora('Searching').start();
    const query = args_[0] ? args_[0].toLowerCase() : '';

    commandPromise = lsRemote(query)
      .then((entries) => {
        if (entries.length === 0) {
          spinner.fail();
          console.error(chalk.red(`Your search '${query}' did not match any plugins`));
          console.error(`${chalk.red('Try')} ${chalk.green('hyper ls-remote')}`);
          // Recorded here rather than thrown: the message above is the whole
          // report, and throwing would hand it to the `catch` below to print a
          // second time.
          process.exitCode = 1;
          return;
        } else {
          const msg = columnify(entries);
          spinner.succeed();
          console.log(msg);
        }
      })
      .catch((error) => {
        spinner.fail();
        console.error(chalk.red(error)); // TODO
        process.exitCode = 1;
      });
  },
  ['s']
);

args.command(
  'list-remote',
  'List plugins available on npm',
  () => {
    const spinner = ora('Searching').start();

    commandPromise = lsRemote()
      .then((entries) => {
        const msg = columnify(entries);
        spinner.succeed();
        console.log(msg);
      })
      .catch((error) => {
        spinner.fail();
        console.error(chalk.red(error)); // TODO
        process.exitCode = 1;
      });
  },
  ['lsr', 'ls-remote']
);

args.command(
  'docs',
  'Open the npm page of a plugin',
  (_name, args_) => {
    const pluginName = assertPluginName(String(args_[0] ?? ''));
    commandPromise = open(`http://ghub.io/${pluginName}`, {wait: false}).then(() => {});
  },
  ['d', 'h', 'home']
);

args.command(
  'version',
  'Show the version of hyper',
  () => {
    console.log(version);
    completeCommand();
  },
  []
);

args.command('<default>', 'Launch Hyper');

args.option(['v', 'verbose'], 'Verbose mode', false);

/**
 * Parses one argv list after `main` has reset the prior command result.
 *
 * `args` types every option as `any`, so this result is narrowed to the one
 * option the launcher reads.
 */
export const parseLaunchFlags = (argv: string[]): LaunchFlags => {
  const parsed = args.parse(argv, {
    name: 'hyper',
    version: false,
    mri: {
      boolean: ['v', 'verbose']
    },
    mainColor: 'yellow',
    subColor: 'dim'
  });
  return {verbose: parsed.verbose === true, positional: args.sub};
};
