/** @file Connect the terminal window to RPC, session launch and queued open requests. */

import {app, BrowserWindow, shell, Menu} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';

import isDev from 'electron-is-dev';

import type {configOptions} from '@shared/types/config';
import {asCommandId, asSessionId} from '../utils/shared-ids';
import type {CommandDispatcher} from '../commands';
import {getDefaultProfile} from '../config';
import type {E2EMarkerSink} from '../config/e2e-marker-sink';
import {icon} from '../config/paths';
import {createWindowOptions} from './window-options';
import fetchNotifications from '../notifications';
import notify from '../notify';
import {windowWarning} from '../renderer-warning';
import createRPC from '../rpc';
import type {RendererDocumentOwner} from '../renderer-requests';
import type {OpenPermissionStore} from '../open-permissions';
import type Session from '../session';
import {SessionOutputRouter} from '../session-output-router';
import type {BackpressureDiagnosticsPort} from '../runtime/output-diagnostics';
import updater from '../updater';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';

import {registerWindowGeometry, windowLifecycle} from './window-events';
import {registerWindowDrops} from './window-drops';
import type {DesktopWindowOpenBinding} from '../desktop-opens';
import type {DesktopSshLaunchPortFactory} from '../desktop-ssh-launch';
import {bindWindowActivation, prepareWindowRuntime, type WindowCreationPorts} from './window-activation';
import type {WindowLaunchFailureFactory} from '../launch-failure';
import {createTerminalWindow} from './terminal-window';
import {registerWindowSessions} from './window-sessions';
import {windowSessionPorts} from './window-session-ports';
import contextMenuTemplate from './contextmenu';

/** Supplies output services for a window without coupling the window to their owner. */
export type WindowOutputDependencies = Readonly<{diagnostics: BackpressureDiagnosticsPort}>;

/** Installs a window's ordered output transport. Example: createOutputRouter(rpc, dependencies). */
function createOutputRouter(
  rpc: ReturnType<typeof createRPC>,
  {diagnostics}: WindowOutputDependencies
): SessionOutputRouter {
  const router = new SessionOutputRouter(
    (data) => rpc.emit('session data', data),
    ({uid, token, bytes}) => rpc.emit('session output barrier', {uid: asSessionId(uid), token, bytes}),
    (transition) => diagnostics.recordBackpressure(transition),
    diagnostics
  );
  router.register(rpc);
  return router;
}

/** Connects a window's RPC controls and native lifecycle events to their owners. */
function registerWindowEvents(
  window: BrowserWindow,
  rpc: ReturnType<typeof createRPC>,
  execCommand: CommandDispatcher,
  outputRouter: SessionOutputRouter
): void {
  registerWindowGeometry(window, rpc);
  rpc.on('open external', ({url}) => void shell.openExternal(url));
  rpc.on('open context menu', (selection) => {
    Menu.buildFromTemplate(contextMenuTemplate(selection, execCommand)).popup({window});
  });
  rpc.on('open hamburger menu', ({x, y}) => {
    Menu.getApplicationMenu()?.popup({x: Math.ceil(x), y: Math.ceil(y)});
  });

  window.on('closed', () => outputRouter.closeAll());
  rpc.on('close', () => window.close());
  rpc.on('command', (command) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    execCommand(asCommandId(command), focusedWindow!);
  });
}

function subscribeToProfile(window: BrowserWindow, profileName: string, cfg: configOptions) {
  const updateBackgroundColor = () => {
    const cfg_ = app.plugins.getDecoratedConfig(profileName);
    window.setBackgroundColor(toElectronBackgroundColor(cfg_.backgroundColor || '#000'));
  };

  // config changes
  const cfgUnsubscribe = app.config.subscribe(() => {
    const cfg_ = app.plugins.getDecoratedConfig(profileName);

    // notify renderer
    window.webContents.send('config change');

    // notify user that shell changes require new sessions
    if (cfg_.shell !== cfg.shell || JSON.stringify(cfg_.shellArgs) !== JSON.stringify(cfg.shellArgs)) {
      notify('Shell configuration changed!', 'Open a new tab or window to start using the new shell');
    }

    // update background colour if necessary
    updateBackgroundColor();

    cfg = cfg_;
  });

  return {configuration: () => cfg, updateBackgroundColor, cfgUnsubscribe};
}

type WindowServices = {
  execCommand: CommandDispatcher;
  markerSink: E2EMarkerSink;
  outputDependencies: WindowOutputDependencies;
  ownsDocument: RendererDocumentOwner;
  permissions: OpenPermissionStore<BrowserWindow['webContents']>;
  opens: DesktopWindowOpenBinding;
  createSshLaunchPort: DesktopSshLaunchPortFactory;
  createLaunchFailureReporter: WindowLaunchFailureFactory;
  sessionRuntime: Readonly<{argv: readonly string[]; platform: NodeJS.Platform}>;
};

type WindowRequest = {
  bounds: BrowserWindowConstructorOptions;
  cfg: configOptions;
  services: WindowServices;
  runtime: WindowCreationPorts;
  initial: ((window: BrowserWindow) => void) | undefined;
  profileName?: string;
};

/**
 * Create an isolated terminal window. Keep main-process services separate from
 * the options passed through plug-ins to the Electron constructor.
 * Example: newWindow({bounds, cfg, services, runtime, profileName: 'default'}).
 */
export function newWindow({
  bounds: options_,
  cfg,
  services,
  runtime,
  initial: fn,
  profileName = getDefaultProfile()
}: WindowRequest): BrowserWindow {
  const {sessionRuntime, opens, createSshLaunchPort, createLaunchFailureReporter} = services;
  const window = createDecoratedWindow({
    cfg,
    bounds: options_,
    runtime,
    platform: sessionRuntime.platform,
    profileName
  });
  const rpc = createRPC(window, services.markerSink, services.ownsDocument);
  const sessions = new Map<string, Session>();
  const outputRouter = createOutputRouter(rpc, services.outputDependencies);

  const {configuration, updateBackgroundColor, cfgUnsubscribe} = subscribeToProfile(window, profileName, cfg);
  const sessionFactory = registerWindowSessions({
    rpc,
    sessions,
    outputRouter,
    profileName,
    configuration,
    warn: windowWarning(window.webContents.id),
    ports: windowSessionPorts(window.webContents, services.permissions, sessionRuntime)
  });

  bindWindowActivation({
    window,
    rpc,
    activation: {
      launch: {opens, createLaunchFailureReporter, createSshLaunchPort},
      sessions: {
        sessionRuntime,
        readLiveSessionCount: () => sessions.size,
        startLocalSession: sessionFactory.startLocalSession,
        createSessionOptions: sessionFactory.mintSessionOptions,
        createSession: sessionFactory.createSession,
        attachSession: sessionFactory.attachSession
      },
      callbacks: {initial: fn, defaultSession: (win) => win.rpc.emit('termgroup add req', {})},
      lifecycle: windowLifecycle(window, {updateBackgroundColor, fetchNotifications, updater, isDev})
    }
  });

  registerWindowEvents(window, rpc, services.execCommand, outputRouter);
  registerWindowDrops(window.webContents, rpc, sessionRuntime.platform, (warning) =>
    console.warn('[Window] Refused dropped link', warning)
  );

  bindWindowLifetime({window, rpc, sessions, outputRouter, updateBackgroundColor, cfgUnsubscribe});
  return window;
}

/** Apply host isolation after plug-ins decorate the native window options. */
function createDecoratedWindow({
  cfg,
  bounds,
  runtime,
  platform,
  profileName
}: Pick<WindowRequest, 'cfg' | 'bounds' | 'runtime'> & {platform: NodeJS.Platform; profileName: string}) {
  const {debug, windowId} = prepareWindowRuntime(runtime);
  const classOpts = {uid: windowId};
  app.plugins.decorateWindowClass(classOpts);

  const options = createWindowOptions(cfg, bounds, {platform, debug, isDev, icon});
  const decorated = app.plugins.getDecoratedBrowserOptions(options);
  const window = createTerminalWindow(BrowserWindow, decorated, app.getAppPath());

  window.profileName = profileName;

  window.uid = classOpts.uid;

  app.plugins.onWindowClass(window);
  window.uid = classOpts.uid;

  return window;
}

type WindowLifetime = Pick<ReturnType<typeof subscribeToProfile>, 'updateBackgroundColor' | 'cfgUnsubscribe'> & {
  window: BrowserWindow;
  rpc: ReturnType<typeof createRPC>;
  sessions: Map<string, Session>;
  outputRouter: SessionOutputRouter;
};

/** Example: navigating a second time releases the previous document's PTYs before the new renderer starts. */
function bindWindowLifetime({
  window,
  rpc,
  sessions,
  outputRouter,
  updateBackgroundColor,
  cfgUnsubscribe
}: WindowLifetime) {
  const deleteSessions = () => {
    outputRouter.closeAll();
    sessions.forEach((session, key) => {
      session.removeAllListeners();
      session.destroy();
      sessions.delete(key);
    });
  };
  // The initial navigation belongs to the sessions just registered.
  let hasNavigated = false;
  window.webContents.on('did-navigate', () => {
    if (hasNavigated) deleteSessions();
    hasNavigated = true;
  });

  // expose internals to extension authors
  window.rpc = rpc;
  window.sessions = sessions;

  const load = () => {
    app.plugins.onWindow(window);
  };

  // load plugins
  load();

  const pluginsUnsubscribe = app.plugins.subscribe((err: unknown) => {
    if (!err) {
      load();
      window.webContents.send('plugins change');
      updateBackgroundColor();
    }
  });

  // the window can be closed by the browser process itself
  window.clean = () => {
    app.config.winRecord(window);
    rpc.destroy();
    deleteSessions();
    cfgUnsubscribe();
    pluginsUnsubscribe();
  };
}
