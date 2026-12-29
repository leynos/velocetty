/** @file Verify named queries through the CLI parser and command ports without external I/O. */
import {expect, spyOn, test} from 'bun:test';
import {commandFixture as fixture} from '../testUtils/cli-commands';
import {commandOutput} from '../../cli/command-output';
import {createLaunchParser, parseLaunchFlags} from '../../cli/commands';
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
  const command = parseLaunchFlags(['bun', 'hyper', 'version'], createLaunchParser());
  const launch = parseLaunchFlags(['bun', 'hyper', 'nested'], createLaunchParser());
  const verboseAlias = parseLaunchFlags(['bun', 'hyper', '-v', 'ls-remote'], createLaunchParser());
  const verboseLong = parseLaunchFlags(['bun', 'hyper', '--verbose', 'nested'], createLaunchParser());

  expect(command).toMatchObject({kind: 'invocation', command: {name: 'version', argument: ''}});
  expect(launch).toEqual({kind: 'invocation', flags: {verbose: false, positional: ['nested']}});
  expect(verboseAlias).toEqual({
    kind: 'invocation',
    flags: {verbose: true, positional: ['ls-remote']},
    command: {name: 'list-remote', argument: ''}
  });
  expect(verboseLong).toMatchObject({kind: 'invocation', flags: {verbose: true}});
});

for (const [alias, name] of [
  ['i', 'install'],
  ['u', 'uninstall'],
  ['rm', 'uninstall'],
  ['remove', 'uninstall'],
  ['ls', 'list'],
  ['s', 'search'],
  ['lsr', 'list-remote'],
  ['ls-remote', 'list-remote'],
  ['d', 'docs'],
  ['h', 'docs'],
  ['home', 'docs']
] as const) {
  test(`command alias ${alias} still selects ${name}`, () => {
    const parsed = parseLaunchFlags(['bun', 'hyper', alias, 'example'], createLaunchParser());
    expect(parsed).toMatchObject({kind: 'invocation', command: {name, argument: 'example'}});
  });
}

test('unknown options return usage without writing stdout or exiting', () => {
  const stdoutWrite = spyOn(process.stdout, 'write').mockImplementation(() => true);
  const processExit = spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('The parser must not exit the process');
  });
  try {
    expect(parseLaunchFlags(['bun', 'hyper', '--verbos'], createLaunchParser())).toEqual({
      kind: 'usage',
      request: {kind: 'unknown-option', option: '--verbos'}
    });
    expect(stdoutWrite).not.toHaveBeenCalled();
    expect(processExit).not.toHaveBeenCalled();
  } finally {
    stdoutWrite.mockRestore();
    processExit.mockRestore();
  }
});

for (const [name, expected] of [
  ['list', ['installed']],
  ['version', ['fixture']],
  ['search', ['example', 'done', 'example']],
  ['list-remote', ['all', 'done', 'example']]
] as const) {
  test(`${name} only produces the requested query effects`, async () => {
    const {ports, events} = fixture();
    const parsed = parseLaunchFlags(['bun', 'hyper', name, 'Example'], createLaunchParser());
    if (parsed.kind !== 'invocation' || !parsed.command) throw new Error('Expected a named command');
    const result = await dispatchCommand(parsed.command, ports);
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
  const parsed = parseLaunchFlags(['bun', 'hyper', 'i', 'example'], createLaunchParser());
  if (parsed.kind !== 'invocation' || !parsed.command) throw new Error('Expected an install command');
  expect(events).toEqual([]);
  expect(await dispatchCommand(parsed.command, ports)).toBe('success');
  expect(events[0]).toBe('install');
});

test('plugin messages use the output port instead of command formatting', async () => {
  const {ports, events} = fixture();
  const emptyPlugins = {...ports.plugins, list: (): string | false => false};

  expect(await dispatchCommand({name: 'list', argument: ''}, {...ports, plugins: emptyPlugins})).toBe('success');
  expect(await dispatchCommand({name: 'install', argument: 'example'}, ports)).toBe('success');
  expect(events).toEqual(['No plugins installed yet.', 'install', 'example installed successfully!']);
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
    commandOutput.message({kind: 'warning', text: 'No plugins installed yet.'});
    commandOutput.message({kind: 'success', text: 'example installed successfully!'});
    expect(log.mock.calls.slice(1).map(([message]) => Bun.stripANSI(String(message)))).toEqual([
      'No plugins installed yet.',
      'example installed successfully!'
    ]);
  } finally {
    error.mockRestore();
    log.mockRestore();
  }
});
