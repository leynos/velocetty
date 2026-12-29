/** @file Actual Session lifecycle ordering with injected PTY and clock ports. */
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {beforeAll, expect, test} from 'bun:test';
import {_init} from '../../../app/config/init';
import {defaultConfigOptions} from '../../testUtils/default-config';
import type SessionClass from '../../../app/session';
import type {SessionRuntimePorts} from '../../../app/session';
import type {SessionKind} from '../../../app/session-environment';
import {registerModuleMock} from '../../testUtils/mock-module';

const noop = () => {};
const appPath = fileURLToPath(new URL('../../../app/', import.meta.url));
const sessionRequire = createRequire(new URL('../../../app/session.ts', import.meta.url));
// Only host composition imports are stubbed; every test executes the actual Session class.
registerModuleMock(sessionRequire.resolve('electron'), () => ({
  app: {getAppPath: () => appPath}
}));
registerModuleMock(fileURLToPath(new URL('../../../app/config.ts', import.meta.url)), () => ({
  getConfig: () => ({}),
  getProfileConfig: () => ({env: {}})
}));
registerModuleMock(fileURLToPath(new URL('../../../app/config/paths.ts', import.meta.url)), () => ({
  cliScriptPath: '/cli/hyper'
}));
registerModuleMock(fileURLToPath(new URL('../../../app/plugins.ts', import.meta.url)), () => ({
  getDecoratedEnv: (env: NodeJS.ProcessEnv) => env
}));
registerModuleMock(sessionRequire.resolve('node-pty'), () => ({
  spawn: () => {
    throw new Error('Tests must inject the PTY spawn port');
  }
}));

let Session: typeof SessionClass;
beforeAll(async () => {
  ({default: Session} = await import('../../../app/session'));
});
type Pty = ReturnType<SessionRuntimePorts['spawn']>;
type SpawnCall = Parameters<SessionRuntimePorts['spawn']>;

class FakePty implements Pty {
  readonly pid = 123;
  readonly cols = 80;
  readonly rows = 24;
  readonly process = 'fake-shell';
  handleFlowControl = false;
  kills = 0;
  private dataListener: (data: string) => void = noop;
  private exitListener: (event: {exitCode: number}) => void = noop;
  constructor(
    private readonly order: string[],
    private readonly initialData = ''
  ) {}
  onData(listener: (data: string) => void) {
    this.dataListener = listener;
    if (this.initialData) listener(this.initialData);
    return {dispose: noop};
  }
  onExit(listener: (event: {exitCode: number}) => void) {
    this.exitListener = listener;
    return {dispose: noop};
  }
  emitData(data: string) {
    this.dataListener(data);
  }
  emitExit(exitCode: number) {
    this.exitListener({exitCode});
  }
  kill() {
    this.kills++;
    this.order.push('kill');
  }
  resize() {}
  clear() {}
  write() {}
  pause() {}
  resume() {}
}

const fixture = (replacementData = '') => {
  let now = 0;
  const order: string[] = [];
  const ptys: FakePty[] = [];
  const spawns: SpawnCall[] = [];
  const environments: Array<[string, string, SessionKind]> = [];
  const warnings: string[] = [];
  const ports: SessionRuntimePorts = {
    spawn(...args) {
      spawns.push(args);
      order.push('spawn');
      const pty = new FakePty(order, ptys.length > 0 ? replacementData : '');
      ptys.push(pty);
      return pty;
    },
    now: () => now,
    environment(profile, shell, kind) {
      environments.push([profile, shell, kind]);
      return {RESOLVED_SHELL: shell};
    },
    warn(message) {
      warnings.push(message);
      order.push('warn');
    },
    defaultShell: '/default-shell',
    useConpty: true
  };
  return {
    order,
    ptys,
    spawns,
    environments,
    warnings,
    ports,
    advance: (milliseconds: number) => {
      now += milliseconds;
    }
  };
};

const observe = (session: SessionClass, order: string[]) => {
  const output: string[] = [];
  session.on('data', (data: string) => {
    output.push(data);
    order.push('data');
  });
  session.on('exit', () => order.push('exit'));
  session.on('pty ready', () => order.push('ready'));
  return output;
};

test('a new PTY receives the exact imported Windows shell argument list', () => {
  for (const shellArgs of [[], ['bash', '-l'], ['-d', 'Debian Test'], undefined]) {
    const f = fixture();
    const config = shellArgs === undefined ? {shell: 'wsl.exe'} : {shell: 'wsl.exe', shellArgs};
    const imported = _init({config}, {config: defaultConfigOptions}, noop);
    const session = new Session(
      {uid: 'session', profile: 'default', shell: imported.config.shell, shellArgs: imported.config.shellArgs},
      f.ports
    );
    try {
      expect(f.spawns.map(([shell, args]) => [shell, args])).toEqual([['wsl.exe', shellArgs ?? ['--login']]]);
    } finally {
      session.destroy();
    }
  }
});

test('destroy flushes buffered output before killing the PTY and ignores later output', () => {
  const f = fixture();
  const session = new Session({uid: 'session', profile: 'work'}, f.ports);
  const output = observe(session, f.order);
  f.order.length = 0;
  f.ptys[0].emitData('buffered');
  expect(output).toEqual([]);
  session.destroy();
  expect(f.order).toEqual(['data', 'kill', 'exit']);
  expect(output).toEqual(['sessionbuffered']);
  expect(f.ptys[0].kills).toBe(1);
  f.ptys[0].emitData('late');
  session.destroy();
  expect(output).toEqual(['sessionbuffered']);
  expect(f.ptys[0].kills).toBe(1);
});

test('a finished PTY flushes before exit and destroy after end never kills it', () => {
  const f = fixture();
  const session = new Session({uid: 'session', profile: 'work'}, f.ports);
  const output = observe(session, f.order);
  f.order.length = 0;
  f.ptys[0].emitData('final');
  f.advance(1000);
  f.ptys[0].emitExit(1);
  expect(f.order).toEqual(['data', 'exit']);
  expect(output).toEqual(['sessionfinal']);
  expect(session.ended).toBe(true);
  session.destroy();
  expect(f.ptys[0].kills).toBe(0);
  expect(f.order).toEqual(['data', 'exit']);
});

test('a fast failure without fallback logs and flushes its diagnostic without exiting', () => {
  const f = fixture();
  const session = new Session({uid: 'session', profile: 'work', shell: '/default-shell', shellArgs: []}, f.ports);
  const output = observe(session, f.order);
  f.order.length = 0;
  f.advance(12);
  f.ptys[0].emitExit(2);
  expect(f.order).toEqual(['warn', 'data']);
  expect(f.warnings).toHaveLength(1);
  expect(f.warnings[0]).toContain('No fallback available');
  expect(output).toEqual([`session${f.warnings[0].replaceAll('\n', '\r\n')}`]);
  expect(session.ended).toBe(false);
  expect(f.spawns).toHaveLength(1);
  session.destroy();
});

test('a fast SSH failure keeps the connection diagnostic and does not respawn', () => {
  const f = fixture();
  const sshArgs = ['-p', '2222', 'alice@host'];
  const session = new Session(
    {uid: 'session', profile: 'work', kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: sshArgs},
    f.ports
  );
  const output = observe(session, f.order);
  f.order.length = 0;
  f.advance(12);
  const earlyExits: number[] = [];
  session.on('ssh startup exit', (duration: number) => earlyExits.push(duration));
  f.ptys[0].emitExit(255);
  expect(earlyExits).toEqual([12]);

  expect(f.order).toEqual(['warn', 'data']);
  expect(f.spawns).toHaveLength(1);
  expect(f.spawns[0]?.[0]).toBe('/usr/bin/ssh');
  expect(f.spawns[0]?.[1]).toEqual(sshArgs);
  expect(f.environments).toEqual([['work', '/usr/bin/ssh', 'ssh']]);
  expect(f.warnings[0]).toContain('it was not replaced with a local shell');
  expect(output).toEqual([`session${f.warnings[0]?.replaceAll('\n', '\r\n')}`]);
  expect(session.ended).toBe(false);
  session.destroy();
});

test('a long-running SSH failure ends without a startup diagnostic or respawn', () => {
  const f = fixture();
  const session = new Session(
    {uid: 'session', profile: 'work', kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['-p', '2222', 'alice@host']},
    f.ports
  );
  const output = observe(session, f.order);
  f.order.length = 0;
  const startupExits: number[] = [];
  session.on('ssh startup exit', (duration: number) => startupExits.push(duration));

  f.advance(1500);
  f.ptys[0].emitExit(255);

  expect(startupExits).toEqual([]);
  expect(f.warnings).toEqual([]);
  expect(output).toEqual([]);
  expect(f.spawns).toHaveLength(1);
  expect(session.ended).toBe(true);
  expect(f.order).toEqual(['exit']);
});

test('fallback respawns the resolved shell and arguments, announcing readiness before new data', () => {
  for (const [shellArgs, expectedShell, expectedArgs] of [
    [['--broken'], '/custom-shell', []],
    [[], '/default-shell', ['--login']]
  ] as const) {
    const f = fixture('replacement output');
    const session = new Session(
      {uid: 'session', profile: 'work', shell: '/custom-shell', shellArgs: [...shellArgs]},
      f.ports
    );
    const output = observe(session, f.order);
    f.order.length = 0;
    f.advance(20);
    f.ptys[0].emitExit(1);
    expect(f.order).toEqual(['warn', 'data', 'spawn', 'ready']);
    expect(f.spawns[1]).toEqual([
      expectedShell,
      [...expectedArgs],
      {cols: undefined, rows: undefined, cwd: undefined, env: {RESOLVED_SHELL: expectedShell}, useConpty: true}
    ]);
    expect(f.environments).toEqual([
      ['work', '/custom-shell', 'shell'],
      ['work', expectedShell, 'shell']
    ]);
    expect(session.shell).toBe(expectedShell);
    session.batcher?.flush();
    expect(f.order).toEqual(['warn', 'data', 'spawn', 'ready', 'data']);
    expect(output.at(-1)).toBe('sessionreplacement output');
    expect(f.ptys[0].kills).toBe(0);
    session.destroy();
  }
});

test('environment failures propagate before PTY spawn without a startup diagnostic', () => {
  const f = fixture();
  const failure = new Error('environment read failed');
  f.ports.environment = () => {
    throw failure;
  };
  expect(() => new Session({uid: 'session', profile: 'work'}, f.ports)).toThrow(failure);
  expect(f.spawns).toEqual([]);
  expect(f.warnings).toEqual([]);
});
