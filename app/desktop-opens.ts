/** @file Register OS activation events and compose their process-queue routes.
 * start passes Electron events to registerDesktopOpens. The resulting DesktopWindowOpenBinding connects
 * window-activation to the process queue.
 */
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
  Pick<OpenQueue<BrowserWindow>, 'bind'> & {markWindowCreationReady: (createWindow: WindowCreator | null) => void}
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

function createWindowGate(app: Electron.App) {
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
  return {
    getLastFocusedWindow: () => (creatorState.kind === 'starting' ? null : app.getLastFocusedWindow()),
    createWindow,
    markWindowCreationReady(create: WindowCreator | null) {
      creatorState = {kind: 'ready', create};
    }
  };
}

function registerOsEvents(
  app: Electron.App,
  launch: string | undefined,
  routes: ReturnType<typeof createDesktopActivationRoutes>,
  log: DesktopOpenLogger
) {
  const openSsh = (url: string) => {
    const result = routes.openSsh(url);
    if (result) reportRouteFailure(result, log);
  };
  const openFile = (path: string) => reportRouteFailure(routes.openFile(path), log);
  if (launch) openSsh(launch);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    openSsh(url);
  });
  app.on('open-file', (event, path) => {
    event.preventDefault();
    openFile(path);
  });
}

/** Example: Linux launches one application process per desktop activation. */
export function registerDesktopOpens(
  app: Electron.App,
  {platform, argv}: Readonly<{platform: string; argv: readonly string[]}>,
  permissions: Pick<OpenPermissionStore<Electron.WebContents>, 'permitOpen'>,
  services: {diagnostics: LaunchDiagnostics; log: DesktopOpenLogger}
): DesktopWindowOpenBinding {
  const gate = createWindowGate(app);
  const queue = createOpenQueue({
    getLastFocusedWindow: gate.getLastFocusedWindow,
    createWindow: gate.createWindow,
    diagnostics: {
      ...createDesktopQueueDiagnostics(services),
      deliveryFailed: (result) => reportRouteFailure(result, services.log)
    }
  });
  const routes = createDesktopActivationRoutes({
    queue,
    ...services,
    deliverFile: (window, path) => {
      permissions.permitOpen(window.webContents, path);
      window.rpc.emit('open file', {path});
    }
  });
  registerOsEvents(app, sshArgument(platform, argv), routes, services.log);
  return {
    bind(window, sessions, initial, defaultSession) {
      const deliver = queue.bind(window, sessions, initial, defaultSession);
      window.webContents.once('destroyed', () => queue.release(window));
      window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) queue.awaitDocument(window);
      });
      return deliver;
    },
    markWindowCreationReady: gate.markWindowCreationReady
  };
}
