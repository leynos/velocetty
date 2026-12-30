/** @file Compose SSH activation for one window and deliver it during RPC initialization.
 * window.ts uses prepareWindowRuntime for startup settings and bindWindowActivation for queued requests.
 * windowLaunchNotifications adapts recovery notices to RPC.
 */
import type {sessionExtraOptions} from '@shared/types/common';
import type {BrowserWindow} from 'electron';
import type {DesktopWindowOpenBinding} from '../desktop-opens';
import {createLaunchFailureNotificationCommand, type WindowLaunchFailureFactory} from '../launch-failure';
import type {DesktopSshLaunchPortFactory} from '../desktop-ssh-launch';
import type {SshLaunch} from '../openssh-adapter';
import type createRPC from '../rpc';
import type Session from '../session';

export type WindowSessionOptions = ConstructorParameters<typeof Session>[0] & Omit<sessionExtraOptions, 'profile'>;
export type WindowActivationPorts = Readonly<{
  opens: DesktopWindowOpenBinding;
  createSshLaunchPort: DesktopSshLaunchPortFactory;
  createLaunchFailureReporter: WindowLaunchFailureFactory;
  sessionRuntime: Readonly<{argv: readonly string[]; platform: string}>;
}>;
export type WindowCreationPorts = Readonly<{
  debugFlags: Readonly<{hyper: boolean; hyperterm: boolean}>;
  createIdentifier: () => string;
}>;
export type PreparedWindowRuntime = Readonly<{
  debug: boolean;
  windowId: string;
  createIdentifier: WindowCreationPorts['createIdentifier'];
}>;
export type WindowSessionPorts<Options extends WindowSessionOptions = WindowSessionOptions> = Readonly<{
  sessionRuntime: Readonly<{argv: readonly string[]; platform: string}>;
  readLiveSessionCount: () => number;
  startLocalSession: () => void;
  createSessionOptions: () => Options;
  createSession: (options: Options & SshLaunch) => Session;
  attachSession: (session: Session, options: Options & SshLaunch) => void;
}>;
export type WindowActivationLifecycle = Readonly<{
  beforeDelivery: () => void;
  afterDelivery: () => void;
}>;
export type WindowActivationCallbacks = Readonly<{
  initial: ((window: BrowserWindow) => void) | undefined;
  defaultSession: (window: BrowserWindow) => void;
}>;
export type BoundWindowActivationPorts<Options extends WindowSessionOptions = WindowSessionOptions> = Readonly<{
  launch: Pick<WindowActivationPorts, 'opens' | 'createSshLaunchPort' | 'createLaunchFailureReporter'>;
  sessions: WindowSessionPorts<Options>;
  lifecycle: WindowActivationLifecycle;
  callbacks: WindowActivationCallbacks;
}>;
type WindowActivationInput<Options extends WindowSessionOptions = WindowSessionOptions> = Readonly<{
  window: BrowserWindow;
  rpc: ReturnType<typeof createRPC>;
  activation: BoundWindowActivationPorts<Options>;
}>;

/** Example: prepareWindowRuntime(flags) keeps window IDs and debug policy injectable. */
export function prepareWindowRuntime({debugFlags, createIdentifier}: WindowCreationPorts): PreparedWindowRuntime {
  return {
    debug: debugFlags.hyper || debugFlags.hyperterm,
    windowId: createIdentifier(),
    createIdentifier
  };
}

/** Example: notify('ssh-launch-failed') emits a fixed notice without launch data. */
export function windowLaunchNotifications(rpc: Pick<BrowserWindow['rpc'], 'emit'>) {
  return createLaunchFailureNotificationCommand((text) =>
    rpc.emit('add notification', {text, url: '', dismissable: true})
  );
}

/** Example: bindWindowActivation installs one ordered RPC-init activation delivery. */
export function bindWindowActivation<Options extends WindowSessionOptions>({
  window,
  rpc,
  activation
}: WindowActivationInput<Options>) {
  const {launch, sessions, lifecycle, callbacks} = activation;
  const reportFailure = launch.createLaunchFailureReporter({
    notify: windowLaunchNotifications(rpc),
    readLiveSessionCount: sessions.readLiveSessionCount,
    startLocalSession: sessions.startLocalSession
  });
  const sshLaunchPort = launch.createSshLaunchPort({
    createOptions: sessions.createSessionOptions,
    createSession: sessions.createSession,
    attachSession: sessions.attachSession,
    failed: reportFailure
  });
  const deliver = launch.opens.bind(window, sshLaunchPort, callbacks.initial, callbacks.defaultSession);

  rpc.on('init', () => {
    lifecycle.beforeDelivery();
    deliver();
    lifecycle.afterDelivery();
  });
}
