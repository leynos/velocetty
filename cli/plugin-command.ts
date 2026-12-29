/** @file Dispatch a parsed command using the services composed by cli/main.ts. */
import chalk from 'chalk';
import type * as api from './api';
import type {Selection} from './commands';
import type {commandOutput} from './command-output';
import type {SearchResults} from './plugin-search';
import {ExpectedFailureError} from './errors';

type Plugins = Pick<
  typeof api,
  'configInspection' | 'configPath' | 'exists' | 'install' | 'uninstall' | 'list' | 'pluginSpecifier'
>;
export type CommandPorts = Readonly<{
  plugins: Plugins;
  version: string;
  openDocs: (name: string) => Promise<void>;
  search: (pattern?: string) => Promise<SearchResults>;
  output: Omit<typeof commandOutput, 'searching'> & {
    searching: () => {succeed: () => void; fail: () => void};
  };
}>;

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
export const checkConfig = (plugins: Pick<Plugins, 'exists' | 'configPath' | 'configInspection'>) => {
  // A permission or I/O fault is not absence: telling the user the file is
  // missing would send them to recreate one that is already there.
  if (plugins.configInspection === 'inaccessible') {
    throw new ExpectedFailureError(
      chalk.red(
        `Error! Config file could not be read: ${plugins.configPath}\n` +
          'Check that the file and its directory are readable, then retry.'
      )
    );
  }
  if (plugins.exists()) {
    return true;
  }
  throw new ExpectedFailureError(
    chalk.red(`Error! Config file not found: ${plugins.configPath}\nPlease launch Hyper and retry.`)
  );
};

async function showRemote(query: string | undefined, {search, output}: CommandPorts) {
  const spinner = output.searching();
  try {
    const entries = await search(query);
    if (query !== undefined && entries.length === 0) {
      spinner.fail();
      output.noResults(query);
      return;
    }
    spinner.succeed();
    output.showResults(entries);
  } catch (error) {
    spinner.fail();
    output.failSearch(error);
  }
}

/** Example: dispatchCommand({name: 'list', argument: ''}, ports) prints installed plugins. */
export async function dispatchCommand({name, argument}: Selection, ports: CommandPorts): Promise<void> {
  const {plugins, output} = ports;
  switch (name) {
    case 'version': {
      return output.print(ports.version);
    }
    case 'docs': {
      return ports.openDocs(assertPluginName(argument));
    }
    case 'search': {
      return showRemote(argument.toLowerCase(), ports);
    }
    case 'list-remote': {
      return showRemote(undefined, ports);
    }
    case 'list': {
      checkConfig(plugins);
      return showInstalled(ports);
    }
    case 'install':
    case 'uninstall': {
      checkConfig(plugins);
      return changePlugin(name, assertPluginName(argument), ports);
    }
  }
}

function showInstalled({plugins, output}: CommandPorts) {
  output.print(plugins.list() || chalk.red('No plugins installed yet.'));
}

async function changePlugin(name: 'install' | 'uninstall', plugin: string, {plugins, output}: CommandPorts) {
  const specifier = plugins.pluginSpecifier(plugin);
  try {
    await plugins[name](specifier);
    output.print(chalk.green(`${plugin} ${name}ed successfully!`));
  } catch (error) {
    output.failed(error);
  }
}
