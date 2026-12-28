/** @file Schedule one main-process local-session recovery after failed desktop launches. */
import type {RecoveryOutcome} from './utils/launch-diagnostics';
import type {BrowserWindow} from 'electron';

type RecoveryReporter = (outcome: RecoveryOutcome, error?: unknown) => void;

type LaunchFailurePorts = Readonly<{
  rpc: Pick<BrowserWindow['rpc'], 'emit'>;
  hasLiveSession: () => boolean;
  startLocalSession: () => void;
  reportRecovery: RecoveryReporter;
  scheduleMicrotask?: (task: () => void) => void;
}>;
export type WindowLaunchFailureContext = Omit<LaunchFailurePorts, 'reportRecovery' | 'scheduleMicrotask'>;
export type WindowLaunchFailureFactory = (context: WindowLaunchFailureContext) => () => void;

/**
 * Creates a reporter that coalesces failures until the synchronous open queue drains.
 *
 * @example
 * ```ts
 * const reportFailure = createLaunchFailureReporter({
 *   rpc, hasLiveSession, startLocalSession, reportRecovery: () => {}
 * });
 * reportFailure();
 * ```
 */
export function createLaunchFailureReporter({
  rpc,
  hasLiveSession,
  startLocalSession,
  reportRecovery,
  scheduleMicrotask = queueMicrotask
}: LaunchFailurePorts) {
  let recoveryPending = false;

  return () => {
    rpc.emit('add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true});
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
        rpc.emit('add notification', {text: 'Unable to start a local terminal.', url: '', dismissable: true});
      } finally {
        recoveryPending = false;
      }
    });
  };
}
