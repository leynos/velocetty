/** @file Verify named queries through the CLI parser and command ports without external I/O. */
import {expect, spyOn, test} from 'bun:test';
import {commandFixture as fixture} from '../testUtils/cli-commands';
import {commandOutput} from '../../cli/command-output';
import {parseLaunchFlags} from '../../cli/commands';
import {dispatchCommand, type CommandPorts} from '../../cli/plugin-command';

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

test('docs rejects a blank name and opens the requested plug-in only', async () => {
  const {ports, events} = fixture();
  await expect(dispatchCommand({name: 'docs', argument: '  '}, ports)).rejects.toThrow();
  expect(await dispatchCommand({name: 'docs', argument: 'sample'}, ports)).toBe('success');
  expect(events).toEqual(['docs sample']);
});

test('uninstall dispatches the named plug-in', async () => {
  const {ports, events} = fixture();
  expect(await dispatchCommand({name: 'uninstall', argument: 'sample'}, ports)).toBe('success');
  expect(events[0]).toBe('uninstall sample');
});

test('search output includes the recovery command and aligned results', () => {
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    commandOutput.noResults('absent');
    expect(error.mock.calls.map(([line]) => Bun.stripANSI(String(line)))).toEqual([
      "Your search 'absent' did not match any plugins",
      'Try hyper ls-remote'
    ]);
    commandOutput.showResults([
      {name: 'one', description: 'first'},
      {name: 'three', description: 'second'}
    ]);
    expect(Bun.stripANSI(String(log.mock.calls[0]?.[0])).trimEnd()).toMatch(/^one +first *\nthree +second$/);
  } finally {
    error.mockRestore();
    log.mockRestore();
  }
});
