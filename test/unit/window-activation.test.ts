/** @file Check grouped window activation ports and injected window runtime values.
 * The suite exercises rpc, session and window-activation.
 */
import {expect, test} from 'bun:test';
import type {BrowserWindow} from 'electron';
import type createRPC from '../../app/rpc';
import type Session from '../../app/session';
import {
  bindWindowActivation,
  prepareWindowRuntime,
  type BoundWindowActivationPorts,
  type WindowActivationPorts,
  type WindowSessionOptions
} from '../../app/ui/window-activation';

function failureReporter(events: string[]): WindowActivationPorts['createLaunchFailureReporter'] {
  return (context) => {
    events.push('create-failure-reporter');
    return () => {
      events.push('report-failure');
      const live = context.readLiveSessionCount();
      events.push(`live:${live}`);
      context.startLocalSession();
    };
  };
}

function sessionPorts(events: string[]): BoundWindowActivationPorts['sessions'] {
  // SAFETY: Only the profile and identifier cross the fake session factory.
  const sessionOptions = {uid: 'test-session', profile: 'default'} as WindowSessionOptions;
  // SAFETY: The binder passes this opaque fake through the session attachment port only.
  const session = {} as Session;

  return {
    sessionRuntime: {argv: ['--safe'], platform: 'linux'},
    readLiveSessionCount: () => {
      events.push('read-live-count');
      return 2;
    },
    startLocalSession: () => events.push('start-local-session'),
    createSessionOptions: () => {
      events.push('create-session-options');
      return sessionOptions;
    },
    createSession: (options) => {
      events.push(`create-session:${options.uid}`);
      return session;
    },
    attachSession: (createdSession, options) => {
      events.push(`attach-session:${createdSession === session}:${options.uid}`);
    }
  };
}

const testLaunch = {kind: 'ssh' as const, shell: 'test-client', shellArgs: ['host.invalid']};

test('binds the SSH port before ordered init delivery through grouped ports', () => {
  const events: string[] = [];
  let onInit: (() => void) | undefined;
  let exerciseSshSessionPorts: (() => void) | undefined;
  let deliveredPort: Parameters<WindowActivationPorts['opens']['bind']>[1] | undefined;
  // SAFETY: This wiring only forwards the window value; it never reads BrowserWindow members.
  const window = {} as BrowserWindow;
  // SAFETY: The activation adapter only registers the `init` callback in this test.
  const rpc = {
    on: (_event: 'init', listener: () => void) => {
      onInit = listener;
    }
  } as ReturnType<typeof createRPC>;
  const opens: WindowActivationPorts['opens'] = {
    bind: (boundWindow, sessionPort, initial, defaultSession) => {
      events.push('bind');
      deliveredPort = sessionPort;
      expect(initial).toBe(initialCallback);
      expect(defaultSession).toBe(defaultSessionCallback);
      return () => {
        events.push('deliver');
        initial?.(boundWindow);
        defaultSession(boundWindow);
      };
    },
    markWindowCreationReady: () => {}
  };
  const createSshLaunchPort: WindowActivationPorts['createSshLaunchPort'] = (ports) => {
    events.push('create-ssh-port');
    exerciseSshSessionPorts = () => {
      const options = {...ports.createOptions(), ...testLaunch};
      const createdSession = ports.createSession(options);
      ports.attachSession(createdSession, options);
      ports.failed();
    };
    return {launch: () => {}, failed: ports.failed, startupExit: () => {}};
  };
  const initialCallback = () => events.push('initial');
  const defaultSessionCallback = () => events.push('default-session');
  const activation: BoundWindowActivationPorts = {
    launch: {opens, createSshLaunchPort, createLaunchFailureReporter: failureReporter(events)},
    sessions: sessionPorts(events),
    lifecycle: {
      beforeDelivery: () => events.push('before'),
      afterDelivery: () => events.push('after')
    },
    callbacks: {initial: initialCallback, defaultSession: defaultSessionCallback}
  };

  bindWindowActivation({window, rpc, activation});
  expect(events).toEqual(['create-failure-reporter', 'create-ssh-port', 'bind']);
  expect(deliveredPort?.failed).toBeDefined();
  if (!exerciseSshSessionPorts) throw new Error('Expected activation ports to be bound');
  exerciseSshSessionPorts();
  expect(events).toEqual([
    'create-failure-reporter',
    'create-ssh-port',
    'bind',
    'create-session-options',
    'create-session:test-session',
    'attach-session:true:test-session',
    'report-failure',
    'read-live-count',
    'live:2',
    'start-local-session'
  ]);

  expect(onInit).toBeDefined();
  onInit?.();
  expect(events.slice(-5)).toEqual(['before', 'deliver', 'initial', 'default-session', 'after']);
});

test('prepares debug policy and identifiers from injected values', () => {
  const generated: string[] = [];
  const runtime = prepareWindowRuntime({
    debugFlags: {hyper: false, hyperterm: true},
    createIdentifier: () => {
      const identifier = `window-${generated.length + 1}`;
      generated.push(identifier);
      return identifier;
    }
  });

  expect(runtime.debug).toBe(true);
  expect(runtime.windowId).toBe('window-1');
  expect(runtime.createIdentifier()).toBe('window-2');
  expect(generated).toEqual(['window-1', 'window-2']);
});

test('either injected debug flag enables the window debug policy', () => {
  const debugFlagCases = [
    {hyper: true, hyperterm: false},
    {hyper: false, hyperterm: true},
    {hyper: false, hyperterm: false}
  ] as const;

  for (const debugFlags of debugFlagCases) {
    const runtime = prepareWindowRuntime({debugFlags, createIdentifier: () => 'window-id'});
    expect(runtime.debug).toBe(debugFlags.hyper || debugFlags.hyperterm);
  }
});
