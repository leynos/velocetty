/** @file Record CLI command effects without contacting the registry. */
import {pluginSpecifier} from '../../cli/api';
import type {CommandPorts} from '../../cli/plugin-command';

const unexpected = (): never => {
  throw new Error('Unexpected CLI effect');
};

export function commandFixture() {
  const events: string[] = [];
  const ports: CommandPorts = {
    plugins: {
      configInspection: 'ok',
      configPath: 'config.json5',
      exists: () => true,
      list: () => 'installed',
      pluginSpecifier,
      install: async () => {
        events.push('install');
      },
      uninstall: async (name) => {
        events.push('uninstall ' + name);
      }
    },
    openDocs: async (name) => {
      events.push('docs ' + name);
    },
    version: 'fixture',
    search: async (query) => {
      events.push(query ?? 'all');
      return [{name: 'example', description: ''}];
    },
    output: {
      print: (text) => {
        events.push(text);
      },
      failed: unexpected,
      noResults: unexpected,
      failSearch: unexpected,
      searching: () => ({fail: unexpected, succeed: () => events.push('done')}),
      showResults: (entries) => {
        events.push(...entries.map((entry) => entry.name));
      }
    }
  };
  return {ports, events};
}
