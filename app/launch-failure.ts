/** @file Compose failure notices, live-session queries and local recovery policy.
 * startup.mts builds createLaunchFailureReporter around createLiveSessionQuery and createLocalRecoveryPolicy.
 * window-activation calls createLaunchFailureNotificationCommand to deliver notices.
 */
import type {RecoveryReporter} from './utils/launch-diagnostics';

type NotificationKind = 'ssh-launch-failed' | 'local-recovery-failed';
type NotificationSink = (text: string) => void;
type RecoveryPolicyPorts = Readonly<{
  hasLiveSession: () => boolean;
  startLocalSession: () => void;
  notifyLocalFailure: () => void;
  reportRecovery: RecoveryReporter;
  scheduleMicrotask?: (task: () => void) => void;
}>;
type LaunchFailurePorts = Readonly<{
  notify: (kind: NotificationKind) => void;
  readLiveSessionCount: () => number;
  startLocalSession: () => void;
  reportRecovery: RecoveryReporter;
  scheduleMicrotask?: (task: () => void) => void;
}>;
export type WindowLaunchFailureContext = Omit<LaunchFailurePorts, 'reportRecovery' | 'scheduleMicrotask'>;
export type WindowLaunchFailureFactory = (context: WindowLaunchFailureContext) => () => void;

/** Example: a live-session count of one answers true without exposing the registry. */
export function createLiveSessionQuery(readLiveSessionCount: () => number) {
  return () => readLiveSessionCount() > 0;
}

/** Example: the notification sink receives a fixed SSH failure message. */
export function createLaunchFailureNotificationCommand(notify: NotificationSink) {
  return (kind: NotificationKind) => {
    const text = kind === 'ssh-launch-failed' ? 'Unable to start OpenSSH.' : 'Unable to start a local terminal.';
    notify(text);
  };
}

/**
 * Creates a policy that coalesces failures until the synchronous open queue drains.
 *
 * @example
 * ~~~ts
 * const recover = createLocalRecoveryPolicy(ports);
 * recover(); // Starts a local session in one main-process microtask.
 * ~~~
 */
export function createLocalRecoveryPolicy({
  hasLiveSession,
  startLocalSession,
  notifyLocalFailure,
  reportRecovery,
  scheduleMicrotask = queueMicrotask
}: RecoveryPolicyPorts) {
  let recoveryPending = false;

  return () => {
    if (recoveryPending || hasLiveSession()) return;
    recoveryPending = true;
    scheduleMicrotask(() => {
      try {
        if (hasLiveSession()) return;
        reportRecovery('started');
        startLocalSession();
        reportRecovery('succeeded');
      } catch (error) {
        reportRecovery('failed', error);
        notifyLocalFailure();
      } finally {
        recoveryPending = false;
      }
    });
  };
}

/** Example: an SSH failure emits its notice, then requests coalesced local recovery. */
export function createLaunchFailureReporter({
  notify,
  readLiveSessionCount,
  startLocalSession,
  reportRecovery,
  scheduleMicrotask
}: LaunchFailurePorts) {
  const recover = createLocalRecoveryPolicy({
    hasLiveSession: createLiveSessionQuery(readLiveSessionCount),
    startLocalSession,
    notifyLocalFailure: () => notify('local-recovery-failed'),
    reportRecovery,
    scheduleMicrotask
  });

  return () => {
    notify('ssh-launch-failed');
    recover();
  };
}
