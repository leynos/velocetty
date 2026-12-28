/** @file Register OS activation events and compose their process-queue routes. */
import {
  createDesktopActivationRoutes,
  createDesktopQueueDiagnostics,
  type DesktopOpenLogger
} from './desktop-activation';
import type {OpenPermissionStore} from './open-permissions';
import type {BrowserWindow} from 'electron';
import {failureKind, type LaunchDiagnostics} from './utils/launch-diagnostics';
import {sshArgument} from './utils/ssh-arguments';
import {createOpenQueue, type OpenQueue, type OpenRouteResult, type WindowCreationResult} from './window-opens';

type WindowCreator = (open: (window: BrowserWindow) => void) => BrowserWindow;
type WindowCreatorState = Readonly<{kind: 'starting'}> | Readonly<{kind: 'ready'; create: WindowCreator | null}>;

export type DesktopWindowOpenBinding = Readonly<
  Pick<OpenQueue, 'bind'> & {markWindowCreationReady: (createWindow: WindowCreator | null) => void}
>;

function reportRouteFailure(result: OpenRouteResult, log: DesktopOpenLogger) {
  if (result.kind !== 'failed') return;
  const fields = {category: 'window-open-failed', reason: result.reason};
  const kind =
    result.error === undefined && result.reason === 'window-creation-unavailable'
      ? 'unavailable'
      : failureKind(result.error);
  log.warn('[desktop-open]', {...fields, kind});
}

/** Example: Linux launches one application process per desktop activation. */
export function registerDesktopOpens(
  app: Electron.App,
  {platform, argv}: Readonly<{platform: string; argv: readonly string[]}>,
  permissions: Pick<OpenPermissionStore<Electron.WebContents>, 'permitOpen'>,
  services: Readonly<{diagnostics: LaunchDiagnostics; log: DesktopOpenLogger}>
): DesktopWindowOpenBinding {
  let creatorState: WindowCreatorState = {kind: 'starting'};
  const createWindow = (open: (window: BrowserWindow) => void): WindowCreationResult => {
    if (creatorState.kind === 'starting') return {kind: 'not-ready'};
    if (!creatorState.create) return {kind: 'unavailable'};
    try {
      creatorState.create(open);
      return {kind: 'created'};
    } catch (error) {
      return {kind: 'failed', error};
    }
  };
  const queue = createOpenQueue({
    getLastFocusedWindow: () => (creatorState.kind === 'starting' ? null : app.getLastFocusedWindow()),
    createWindow,
    diagnostics: createDesktopQueueDiagnostics(services)
  });
  const routes = createDesktopActivationRoutes({queue, permissions, ...services});
  const openSsh = (url: string) => {
    const result = routes.openSsh(url);
    if (result) reportRouteFailure(result, services.log);
  };
  const openFile = (path: string) => reportRouteFailure(routes.openFile(path), services.log);
  const launch = sshArgument(platform, argv);
  if (launch) openSsh(launch);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    openSsh(url);
  });
  app.on('open-file', (event, path) => {
    event.preventDefault();
    openFile(path);
  });
  return {
    bind: queue.bind,
    markWindowCreationReady: (create) => {
      creatorState = {kind: 'ready', create};
    }
  };
}
