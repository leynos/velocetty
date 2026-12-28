/** @file Check the ordered RPC-init wiring for one window's desktop activations. */
import {expect, test} from 'bun:test';
import type {BrowserWindow} from 'electron';
import type createRPC from '../../app/rpc';
import {
  bindWindowActivation,
  type WindowActivationPorts,
  type WindowSessionOptions
} from '../../app/ui/window-activation';

const createSessionOptions = (): WindowSessionOptions => {
  throw new Error('Session options are not created while binding activation ports');
};

test('binds the SSH port before ordered init delivery', () => {
  const events: string[] = [];
  let onInit: (() => void) | undefined;
  let reportFailure: (() => void) | undefined;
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
    bind: (_window, sessionPort, initial, defaultSession) => {
      events.push('bind');
      deliveredPort = sessionPort;
      expect(initial).toBe(initialCallback);
      expect(defaultSession).toBe(defaultSessionCallback);
      return () => events.push('deliver');
    },
    markWindowCreationReady: () => {}
  };
  const createLaunchFailureReporter: WindowActivationPorts['createLaunchFailureReporter'] = () => {
    events.push('create-failure-reporter');
    reportFailure = () => events.push('report-failure');
    return reportFailure;
  };
  const createSshLaunchPort: WindowActivationPorts['createSshLaunchPort'] = (ports) => {
    events.push('create-ssh-port');
    expect(ports.createOptions === createSessionOptions).toBe(true);
    ports.failed();
    return {launch: () => {}, failed: ports.failed, startupExit: () => {}};
  };
  const initialCallback = () => events.push('initial');
  const defaultSessionCallback = () => events.push('default-session');

  bindWindowActivation({
    window,
    rpc,
    activation: {
      opens,
      createSshLaunchPort,
      createLaunchFailureReporter,
      sessionRuntime: {argv: [], platform: 'linux'}
    },
    readLiveSessionCount: () => 0,
    startLocalSession: () => {},
    createSessionOptions,
    createSession: () => {
      throw new Error('Session creation is not part of activation binding');
    },
    attachSession: () => {},
    initial: initialCallback,
    defaultSession: defaultSessionCallback,
    beforeDelivery: () => events.push('before'),
    afterDelivery: () => events.push('after')
  });

  expect(events).toEqual(['create-failure-reporter', 'create-ssh-port', 'report-failure', 'bind']);
  expect(deliveredPort?.failed).toBe(reportFailure);
  expect(onInit).toBeDefined();
  onInit?.();
  expect(events).toEqual([
    'create-failure-reporter',
    'create-ssh-port',
    'report-failure',
    'bind',
    'before',
    'deliver',
    'after'
  ]);
});
