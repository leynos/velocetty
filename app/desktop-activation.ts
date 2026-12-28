/** @file Route accepted desktop activations and report bounded queue outcomes. */
import {failureKind, type LaunchDiagnostics} from './utils/launch-diagnostics';
import {inspectSshAddress} from './utils/ssh-address';
import type {OpenPermissionStore} from './open-permissions';
import type {OpenQueue, OpenRouteResult} from './window-opens';

export type DesktopOpenLogger = Readonly<{
  warn: (event: string, fields: Readonly<Record<string, string | number>>) => void;
  debug: (event: string, fields: Readonly<Record<string, string | number>>) => void;
}>;
type DesktopQueue = Pick<OpenQueue, 'route' | 'ssh'>;
type DesktopActivationDependencies = Readonly<{
  queue: DesktopQueue;
  diagnostics: LaunchDiagnostics;
  log: DesktopOpenLogger;
  permissions: Pick<OpenPermissionStore<Electron.WebContents>, 'permitOpen'>;
}>;

/** Example: createDesktopQueueDiagnostics reports bounded queue events through the supplied logger. */
export function createDesktopQueueDiagnostics({
  diagnostics,
  log
}: Pick<DesktopActivationDependencies, 'diagnostics' | 'log'>) {
  return {
    measureLaunch: (command: () => void) => diagnostics.measure('launch', command),
    failed(error: unknown) {
      diagnostics.recordLaunchOutcome('ssh-launch-failed');
      log.warn('[desktop-open]', {category: 'ssh-launch-failed', kind: failureKind(error)});
    },
    queued(count: number) {
      log.debug('[desktop-open]', {category: 'queued', count});
    },
    delivered(count: number) {
      log.debug('[desktop-open]', {category: 'delivered', count});
    }
  };
}

/** Example: createDesktopActivationRoutes sends valid SSH URLs and files through the process queue. */
export function createDesktopActivationRoutes({queue, diagnostics, log, permissions}: DesktopActivationDependencies) {
  const openSsh = (url: string): OpenRouteResult | undefined => {
    const destination = inspectSshAddress(url);
    diagnostics.recordLaunchOutcome(destination.kind === 'destination' ? 'ssh-accepted' : 'ssh-rejected');
    if (destination.kind === 'destination') return queue.ssh(destination);
    log.warn('[desktop-open]', {category: 'invalid-ssh-url', reason: destination.reason});
    return undefined;
  };
  const openFile = (path: string) =>
    queue.route((window) => {
      permissions.permitOpen(window.webContents, path);
      window.rpc.emit('open file', {path});
    });

  return {openSsh, openFile};
}
