/** @file Verify named queries through the CLI parser and command ports without external I/O. */
import {expect, spyOn, test} from 'bun:test';
import {pluginSpecifier} from '../../cli/api';
import {commandOutput} from '../../cli/command-output';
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

const quietCommandOutput: CommandPorts['output'] = {
  ...commandOutput,
  searching: () => ({
    fail: () => {},
    succeed: () => {}
  })
};

const expectFailedSearch = async (
  argument: string,
  search: CommandPorts['search'],
  errorCount: number
): Promise<void> => {
  const {ports} = fixture();
  const commandError = spyOn(console, 'error').mockImplementation(() => {});
  const priorExitCode = process.exitCode;
  try {
    const result = await dispatchCommand({name: 'search', argument}, {...ports, search, output: quietCommandOutput});

    expect(result).toBe('failure');
    expect(commandError).toHaveBeenCalledTimes(errorCount);
    expect(process.exitCode).toBe(priorExitCode);
  } finally {
    commandError.mockRestore();
  }
};

test('each invocation parses command state from its own argv', () => {
  const command = parseLaunchFlags(['bun', 'hyper', 'version']);
  const launch = parseLaunchFlags(['bun', 'hyper', 'nested']);
  const verboseAlias = parseLaunchFlags(['bun', 'hyper', '-v', 'ls-remote']);
  const verboseLong = parseLaunchFlags(['bun', 'hyper', '--verbose', 'nested']);

  expect(command.command).toEqual({name: 'version', argument: ''});
  expect(launch).toEqual({flags: {verbose: false, positional: ['nested']}});
  expect(verboseAlias).toEqual({
    flags: {verbose: true, positional: ['ls-remote']},
    command: {name: 'list-remote', argument: ''}
  });
  expect(verboseLong.flags.verbose).toBe(true);
});

for (const [name, expected] of [
  ['list', ['installed']],
  ['version', ['fixture']],
  ['search', ['example', 'done', 'example']],
  ['list-remote', ['all', 'done', 'example']]
] as const) {
  test(`${name} only produces the requested query effects`, async () => {
    const {ports, events} = fixture();
    const {command} = parseLaunchFlags(['bun', 'hyper', name, 'Example']);
    if (!command) throw new Error('Expected a named command');
    const result = await dispatchCommand(command, ports);
    expect(result).toBe('success');
    expect(events).toEqual([...expected]);
  });
}

test('empty search results return failure without writing process exit status', async () => {
  await expectFailedSearch('missing', async () => [], 2);
});

test('search failures return failure without writing process exit status', async () => {
  await expectFailedSearch(
    'example',
    async () => {
      throw new Error('offline');
    },
    1
  );
});

test('an install request waits for explicit dispatch', async () => {
  const {ports, events} = fixture();
  const {command} = parseLaunchFlags(['bun', 'hyper', 'i', 'example']);
  if (!command) throw new Error('Expected an install command');
  expect(events).toEqual([]);
  expect(await dispatchCommand(command, ports)).toBe('success');
  expect(events[0]).toBe('install');
});

test('a rejected plugin mutation returns command failure', async () => {
  const {ports, events} = fixture();
  const error = new Error('install failed');
  const commandPorts: CommandPorts = {
    ...ports,
    plugins: {
      ...ports.plugins,
      install: async () => {
        throw error;
      }
    },
    output: {...ports.output, failed: (failure) => events.push(String(failure))}
  };

  expect(await dispatchCommand({name: 'install', argument: 'example'}, commandPorts)).toBe('failure');
  expect(events).toEqual(['Error: install failed']);
});
