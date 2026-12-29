/** @file Verify named queries through the CLI parser and command ports without external I/O. */
import {expect, test} from 'bun:test';
import {pluginSpecifier} from '../../cli/api';
import {parseLaunchFlags} from '../../cli/commands';
import {dispatchCommand, type CommandPorts} from '../../cli/plugin-command';

const unexpected = (): never => {
  throw new Error('Unexpected CLI effect');
};

function fixture() {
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
      uninstall: unexpected
    },
    openDocs: unexpected,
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

for (const [name, expected] of [
  ['list', ['installed']],
  ['version', ['fixture']],
  ['search', ['example', 'done', 'example']],
  ['list-remote', ['all', 'done', 'example']]
] as const) {
  test(name + ' only produces the requested query effects', async () => {
    const {ports, events} = fixture();
    const {command} = parseLaunchFlags(['bun', 'hyper', name, 'Example']);
    if (!command) throw new Error('Expected a named command');
    await dispatchCommand(command, ports);
    expect(events).toEqual([...expected]);
  });
}

test('an install request waits for explicit dispatch', async () => {
  const {ports, events} = fixture();
  const {command} = parseLaunchFlags(['bun', 'hyper', 'i', 'example']);
  if (!command) throw new Error('Expected an install command');
  expect(events).toEqual([]);
  await dispatchCommand(command, ports);
  expect(events[0]).toBe('install');
});
