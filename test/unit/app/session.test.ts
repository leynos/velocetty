/** @file Actual Session lifecycle ordering with injected PTY and clock ports. */
import fc from 'fast-check';
import {SessionOutputRouter} from '../../../app/session-output-router';
import {createOffsetSeededChannelFactory} from '../../testUtils/seed-output-offset';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {beforeAll, expect, test} from 'bun:test';
import {PTY_BATCH_MAX_BYTES} from '../../../app/constants/runtime-telemetry';
import type SessionClass from '../../../app/session';
import type {SessionRuntimePorts} from '../../../app/session';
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
  const environments: Array<[string, string]> = [];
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
    environment(profile, shell) {
      environments.push([profile, shell]);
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

class RestoreRpc {
  private restoreListener: ((payload: unknown) => void) | undefined;

  on(event: 'session output ack' | 'session output restore', listener: (payload: unknown) => void): void {
    if (event === 'session output restore') this.restoreListener = listener;
  }

  restore(payload: unknown): void {
    this.restoreListener?.(payload);
  }
}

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
      ['work', '/custom-shell'],
      ['work', expectedShell]
    ]);
    expect(session.shell).toBe(expectedShell);
    session.batcher?.flush();
    expect(f.order).toEqual(['warn', 'data', 'spawn', 'ready', 'data']);
    expect(output.at(-1)).toBe('sessionreplacement output');
    expect(f.ptys[0].kills).toBe(0);
    session.destroy();
  }
});

test('a threshold flush accepts the next chunk before a data listener destroys the session', () => {
  const f = fixture();
  const session = new Session({uid: 'session', profile: 'work', shell: '/custom-shell', shellArgs: []}, f.ports);
  const output = observe(session, f.order);
  const prefix = 'x'.repeat(PTY_BATCH_MAX_BYTES - Buffer.byteLength('session') - 1);
  f.order.length = 0;
  session.once('data', () => session.destroy());

  f.ptys[0].emitData(prefix);
  f.ptys[0].emitData('X');
  expect(output).toEqual([`session${prefix}`, 'sessionX']);
  expect(f.order.filter((event) => event === 'data' || event === 'exit')).toEqual(['data', 'data', 'exit']);
  session.batcher?.flush();
  expect(f.order.at(-1)).toBe('exit');
  expect(output).toHaveLength(2);
});

test('an earlier listener can close either generation without overtaking the router', () => {
  const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
  const prefix = 'x'.repeat(PTY_BATCH_MAX_BYTES - uid.length - 1);
  fc.assert(
    fc.property(fc.boolean(), fc.string({minLength: 1, maxLength: 24}), (fallback, next) => {
      const f = fixture();
      const session = new Session({uid, profile: 'work', shell: '/custom-shell', shellArgs: []}, f.ports);
      if (fallback) f.ptys[0].emitExit(1);
      const pty = f.ptys[fallback ? 1 : 0];
      const events: string[] = [];
      session.once('data', () => session.destroy());
      new SessionOutputRouter((frame) => events.push(frame), noop).attach(uid, session);
      session.on('exit', () => events.push('exit'));
      pty.emitData(prefix);
      pty.emitData(next);
      expect(events[0] === uid + prefix).toBe(true);
      expect(events.slice(1)).toEqual([uid + next, 'exit']);
    }),
    {seed: 359, numRuns: 32}
  );
});

test('fallback finish publishes all output before a re-entrant destroy exits the session', () => {
  for (const splitsBeforeTail of [false, true]) {
    const f = fixture();
    const session = new Session(
      {uid: 'session', profile: 'work', shell: '/custom-shell', shellArgs: ['--broken']},
      f.ports
    );
    const output = observe(session, f.order);
    const bufferedPrefix = 'x'.repeat(PTY_BATCH_MAX_BYTES - Buffer.byteLength('session') - 1);
    f.order.length = 0;
    if (splitsBeforeTail) f.ptys[0].emitData(bufferedPrefix);

    let destroyed = false;
    session.on('data', () => {
      if (destroyed) return;
      destroyed = true;
      session.destroy();
    });
    f.advance(20);
    f.ptys[0].emitExit(1);

    const diagnostic = f.warnings[0]?.replaceAll('\n', '\r\n');
    expect(diagnostic).toBeDefined();
    expect(destroyed).toBe(true);
    expect(session.ended).toBe(true);
    expect(f.spawns).toHaveLength(1);
    expect(f.ptys[0].kills).toBe(1);
    expect(output).toEqual(
      splitsBeforeTail ? [`session${bufferedPrefix}`, `session${diagnostic}`] : [`session${diagnostic}`]
    );
    expect(f.order.at(-1)).toBe('exit');
    expect(f.order.lastIndexOf('data')).toBeLessThan(f.order.indexOf('exit'));
  }
});

test('restore flushes a real Session through the output channel and closes it on exit', () => {
  const f = fixture();
  const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
  const session = new Session({uid, profile: 'work'}, f.ports);
  const rpc = new RestoreRpc();
  const frames: string[] = [];
  const barriers: Array<{uid: string; token: number; bytes: number}> = [];
  const router = new SessionOutputRouter(
    (data) => frames.push(data),
    (barrier) => barriers.push(barrier)
  );
  router.register(rpc);
  router.attach(uid, session);
  try {
    f.ptys[0].emitData('first');
    rpc.restore({uid, token: 1});
    f.ptys[0].emitData('second');
    rpc.restore({uid, token: 2});

    expect(frames).toEqual([`${uid}first`, `${uid}second`]);
    expect(barriers).toEqual([
      {uid, token: 1, bytes: Buffer.byteLength('first')},
      {uid, token: 2, bytes: Buffer.byteLength('firstsecond')}
    ]);

    session.destroy();
    f.ptys[0].emitData('late');
    rpc.restore({uid, token: 3});
    expect(frames).toHaveLength(2);
    expect(barriers).toHaveLength(2);
    expect(f.ptys[0].kills).toBe(1);
  } finally {
    session.destroy();
    router.closeAll();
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

test('offset exhaustion while flushing a failed shell prevents fallback', () => {
  const f = fixture();
  const uid = '33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2';
  const session = new Session({uid, profile: 'work', shell: '/custom-shell', shellArgs: ['--broken']}, f.ports);
  const frames: string[] = [];
  const router = new SessionOutputRouter((frame) => frames.push(frame), noop, undefined, undefined, {
    onOutputOffsetExhausted: (_sessionUid, owner) => owner.exit(),
    channelFactory: createOffsetSeededChannelFactory(uid, Number.MAX_SAFE_INTEGER)
  });
  router.attach(uid, session);
  session.on('exit', () => f.order.push('exit'));
  f.order.length = 0;
  f.advance(20);
  f.ptys[0].emitExit(1);
  expect(f.spawns).toHaveLength(1);
  expect(f.order).toEqual(['warn', 'kill', 'exit']);
  expect(frames).toEqual([]);
});

for (const end of ['destroy', 'exit', 'fallback']) {
  test(`${end} drains an incomplete byte sequence before leaving its PTY generation`, () => {
    const f = fixture();
    const session = new Session(
      {uid: 'session', profile: 'work', shell: '/custom-shell', shellArgs: ['--broken']},
      f.ports
    );
    const output = observe(session, f.order);
    const old = session.batcher;
    if (!old) throw new Error('Expected an active batcher');
    old.write(Buffer.from([240, 159]));
    old.flush();
    expect(output).toEqual([]);
    if (end === 'destroy') session.destroy();
    else {
      f.advance(end === 'exit' ? 1000 : 20);
      f.ptys[0].emitExit(1);
    }
    expect(output[0]?.startsWith('session�')).toBe(true);
    old.finish();
    f.ptys[0].emitData('late');
    f.ptys[0].emitExit(1);
    session.batcher?.flush();
    expect(output).toHaveLength(1);
    expect(f.ptys).toHaveLength(end === 'fallback' ? 2 : 1);
    session.destroy();
  });
}
