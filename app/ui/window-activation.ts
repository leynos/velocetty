/** @file Compose SSH activation for one window and deliver it during RPC initialization. */
import type {sessionExtraOptions} from '@shared/types/common';
import type {BrowserWindow} from 'electron';
import type {DesktopWindowOpenBinding} from '../desktop-opens';
import type {WindowLaunchFailureFactory} from '../launch-failure';
import type {DesktopSshLaunchPortFactory} from '../desktop-ssh-launch';
import type createRPC from '../rpc';
import type Session from '../session';

export type WindowSessionOptions = ConstructorParameters<typeof Session>[0] & Omit<sessionExtraOptions, 'profile'>;
export type WindowActivationPorts = Readonly<{
  opens: DesktopWindowOpenBinding;
  createSshLaunchPort: DesktopSshLaunchPortFactory;
  createLaunchFailureReporter: WindowLaunchFailureFactory;
  sessionRuntime: Readonly<{argv: readonly string[]; platform: string}>;
}>;
type WindowActivationInput = Readonly<{
  window: BrowserWindow;
  rpc: ReturnType<typeof createRPC>;
  activation: WindowActivationPorts;
  readLiveSessionCount: () => number;
  startLocalSession: () => void;
  createSessionOptions: () => WindowSessionOptions;
  createSession: (options: WindowSessionOptions) => Session;
  attachSession: (session: Session, options: WindowSessionOptions) => void;
  initial: ((window: BrowserWindow) => void) | undefined;
  defaultSession: (window: BrowserWindow) => void;
  beforeDelivery: () => void;
  afterDelivery: () => void;
}>;

/** Example: bindWindowActivation installs one ordered RPC-init activation delivery. */
export function bindWindowActivation({
  window,
  rpc,
  activation,
  readLiveSessionCount,
  startLocalSession,
  createSessionOptions,
  createSession,
  attachSession,
  initial,
  defaultSession,
  beforeDelivery,
  afterDelivery
}: WindowActivationInput) {
  const reportFailure = activation.createLaunchFailureReporter({
    rpc,
    readLiveSessionCount,
    startLocalSession
  });
  const sshLaunchPort = activation.createSshLaunchPort({
    createOptions: createSessionOptions,
    createSession,
    attachSession,
    failed: reportFailure
  });
  const deliver = activation.opens.bind(window, sshLaunchPort, initial, defaultSession);

  rpc.on('init', () => {
    beforeDelivery();
    deliver();
    afterDelivery();
  });
}
