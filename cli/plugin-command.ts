/** @file Dispatch a parsed command using the services composed by cli/main.ts. */
import type {ConfigInspection} from '@shared/config/config-tree';
import type {Selection} from './commands';
import type {SearchResults} from './plugin-search';
import {ExpectedFailureError} from './errors';

export type PluginCommandApi = Readonly<{
  configInspection: ConfigInspection;
  configPath: string;
  exists: () => boolean;
  install: (plugin: string) => Promise<void>;
  list: () => string | false;
  pluginSpecifier: (plugin: string) => string;
  uninstall: (plugin: string) => Promise<void>;
}>;

export type CommandMessage = Readonly<{kind: 'plain' | 'success' | 'warning'; text: string}>;

export type CommandOutputPort = Readonly<{
  failed: (error: unknown) => void;
  failSearch: (error: unknown) => void;
  message: (message: CommandMessage) => void;
  noResults: (query: string) => void;
  searching: () => {succeed: () => void; fail: () => void};
  showResults: (entries: SearchResults) => void;
}>;

export type CommandPorts = Readonly<{
  plugins: PluginCommandApi;
  version: string;
  openDocs: (name: string) => Promise<void>;
  search: (pattern?: string) => Promise<SearchResults>;
  output: CommandOutputPort;
}>;

export type CommandResult = 'success' | 'failure';

/**
 * Rejects a blank plugin name before it reaches npm or the filesystem.
 *
 * @param pluginName - The name typed on the command line.
 * @returns The trimmed name.
 * @throws {ExpectedFailureError} When the name is empty or whitespace only.
 */
const assertPluginName = ({argument}: Pick<Selection, 'argument'>): string => {
  const normalizedPluginName = argument.trim();
  if (!normalizedPluginName) {
    throw new ExpectedFailureError('Plugin name is required');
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
export const checkConfig = (plugins: Pick<PluginCommandApi, 'exists' | 'configPath' | 'configInspection'>) => {
  // A permission or I/O fault is not absence: telling the user the file is
  // missing would send them to recreate one that is already there.
  if (plugins.configInspection === 'inaccessible') {
    throw new ExpectedFailureError(
      `Error! Config file could not be read: ${plugins.configPath}\n` +
        'Check that the file and its directory are readable, then retry.'
    );
  }
  if (plugins.exists()) {
    return true;
  }
  throw new ExpectedFailureError(`Error! Config file not found: ${plugins.configPath}\nPlease launch Hyper and retry.`);
};

async function showRemote(query: string | undefined, {search, output}: CommandPorts): Promise<CommandResult> {
  const spinner = output.searching();
  try {
    const entries = await search(query);
    if (query !== undefined && entries.length === 0) {
      spinner.fail();
      output.noResults(query);
      return 'failure';
    }
    spinner.succeed();
    output.showResults(entries);
    return 'success';
  } catch (error) {
    spinner.fail();
    output.failSearch(error);
    return 'failure';
  }
}

/** Example: dispatchCommand({name: 'list', argument: ''}, ports) prints installed plugins. */
export async function dispatchCommand({name, argument}: Selection, ports: CommandPorts): Promise<CommandResult> {
  const {plugins, output} = ports;
  switch (name) {
    case 'version': {
      output.message({kind: 'plain', text: ports.version});
      return 'success';
    }
    case 'docs': {
      await ports.openDocs(assertPluginName({argument}));
      return 'success';
    }
    case 'search': {
      return showRemote(argument.toLowerCase(), ports);
    }
    case 'list-remote': {
      return showRemote(undefined, ports);
    }
    case 'list': {
      checkConfig(plugins);
      showInstalled(ports);
      return 'success';
    }
    case 'install':
    case 'uninstall': {
      checkConfig(plugins);
      return changePlugin({name, plugin: assertPluginName({argument}), ports});
    }
  }
  return 'failure';
}

function showInstalled({plugins, output}: CommandPorts) {
  const installed = plugins.list();
  if (installed) {
    output.message({kind: 'plain', text: installed});
    return;
  }
  output.message({kind: 'warning', text: 'No plugins installed yet.'});
}

async function changePlugin({
  name,
  plugin,
  ports: {plugins, output}
}: Readonly<{name: 'install' | 'uninstall'; plugin: string; ports: CommandPorts}>): Promise<CommandResult> {
  const specifier = plugins.pluginSpecifier(plugin);
  try {
    await plugins[name](specifier);
    output.message({kind: 'success', text: `${plugin} ${name}ed successfully!`});
    return 'success';
  } catch (error) {
    output.failed(error);
    return 'failure';
  }
}
