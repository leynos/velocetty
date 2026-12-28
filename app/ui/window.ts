/** @file Connect the terminal window to RPC, session launch and queued open requests. */

import {app, BrowserWindow, shell, Menu} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';

import isDev from 'electron-is-dev';
import {v4 as uuidv4} from 'uuid';
import type {configOptions} from '@shared/types/config';
import {asCommandId, asSessionId} from '../utils/shared-ids';
import type {CommandDispatcher} from '../commands';
import {getDefaultProfile} from '../config';
import type {E2EMarkerSink} from '../config/e2e-marker-sink';
import {icon} from '../config/paths';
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

import {registerWindowDrops} from './window-drops';
import {createOpenDelivery} from '../window-opens';
import {createTerminalWindow} from './terminal-window';
import {registerWindowSessions} from './window-sessions';
import {windowSessionPorts} from './window-session-ports';
import contextMenuTemplate from './contextmenu';

/** Supplies output services for a window without coupling the window to their owner. */
export type WindowOutputDependencies = Readonly<{diagnostics: BackpressureDiagnosticsPort}>;

/** Builds Electron options before plugin decoration. Example: createWindowOptions(cfg, {width: 800}). */
function createWindowOptions(
  cfg: configOptions,
  options: BrowserWindowConstructorOptions
): BrowserWindowConstructorOptions {
  return {
    minWidth: 370,
    minHeight: 190,
    backgroundColor: toElectronBackgroundColor(cfg.backgroundColor || '#000'),
    titleBarStyle: 'hiddenInset',
    title: 'Hyper.app',
    // we want to go frameless on Windows and Linux
    frame: process.platform === 'darwin',
    transparent: process.platform === 'darwin',
    icon,
    show: Boolean(process.env.HYPER_DEBUG || process.env.HYPERTERM_DEBUG || isDev),
    acceptFirstMouse: true,
    ...options
  };
}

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
  rpc.on('unmaximize', () => window.unmaximize());
  rpc.on('maximize', () => window.maximize());
  rpc.on('minimize', () => window.minimize());
  rpc.on('open external', ({url}) => void shell.openExternal(url));
  rpc.on('open context menu', (selection) => {
    Menu.buildFromTemplate(contextMenuTemplate(selection, execCommand)).popup({window});
  });
  rpc.on('open hamburger menu', ({x, y}) => {
    Menu.getApplicationMenu()?.popup({x: Math.ceil(x), y: Math.ceil(y)});
  });

  // Keep renderer geometry notifications alongside the native transitions.
  const onGeometryChange = () => rpc.emit('windowGeometry change', {isMaximized: window.isMaximized()});
  window.on('closed', () => outputRouter.closeAll());
  window.on('maximize', onGeometryChange);
  window.on('unmaximize', onGeometryChange);
  window.on('minimize', onGeometryChange);
  window.on('restore', onGeometryChange);
  window.on('move', () => {
    const position = window.getPosition();
    rpc.emit('move', {bounds: {x: position[0], y: position[1]}});
  });
  rpc.on('close', () => window.close());
  rpc.on('command', (command) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    execCommand(asCommandId(command), focusedWindow!);
  });
  rpc.win.on('enter-full-screen', () => rpc.emit('enter full screen'));
  rpc.win.on('leave-full-screen', () => rpc.emit('leave full screen'));
}

/**
 * Creates a window and the RPC server that serves it.
 *
 * @param options_ - The window constructor options the caller chose.
 * @param cfg - The decorated configuration for the window's profile.
 * @param execCommand - The dispatcher the window and its menus send commands to.
 * @param markerSink - Receives the renderer markers; it discards them outside
 *   the lane and writes them when the lane started this process.
 * @param outputDependencies - The output services supplied by the process root.
 *   Keep these named services separate from options_ because the window options
 *   are passed to Electron and plugins. Only the router needs diagnostics.
 * @param ownsDocument - The process registry's owner check for renderer events.
 * @param permissions - The process-owned grants for this window's web contents.
 * @param fn - Replaces the default session on first renderer initialization.
 * @param profileName - The profile whose configuration the window uses.
 * @returns The window, ready to load its page.
 *
 * @example
 * ```ts
 * newWindow({width, height}, cfg, execCommand, silentMarkerSink, {diagnostics}, ownsDocument, permissions);
 * ```
 */
export function newWindow(
  options_: BrowserWindowConstructorOptions,
  cfg: configOptions,
  execCommand: CommandDispatcher,
  markerSink: E2EMarkerSink,
  outputDependencies: WindowOutputDependencies,
  ownsDocument: RendererDocumentOwner,
  permissions: OpenPermissionStore<BrowserWindow['webContents']>,
  fn?: (win: BrowserWindow) => void,
  profileName: string = getDefaultProfile()
): BrowserWindow {
  const classOpts = Object.assign({uid: uuidv4()});
  app.plugins.decorateWindowClass(classOpts);

  const decorated = app.plugins.getDecoratedBrowserOptions(createWindowOptions(cfg, options_));
  const window = createTerminalWindow(BrowserWindow, decorated, app.getAppPath());

  window.pendingOpens = [];
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) window.pendingOpens ??= [];
  });
  window.profileName = profileName;

  window.uid = classOpts.uid;

  app.plugins.onWindowClass(window);
  window.uid = classOpts.uid;

  const rpc = createRPC(window, markerSink, ownsDocument);
  const sessions = new Map<string, Session>();
  const outputRouter = createOutputRouter(rpc, outputDependencies);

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

  const deliver = createOpenDelivery<BrowserWindow>(app, window, fn, (win) => {
    win.rpc.emit('termgroup add req', {});
  });
  rpc.on('init', () => {
    window.show();
    updateBackgroundColor();
    deliver();
    fetchNotifications(window);
    // auto updates
    if (isDev) {
      console.log('ignoring auto updates during dev');
    } else {
      updater(window);
    }
  });

  window.launchSsh = registerWindowSessions({
    rpc,
    sessions,
    outputRouter,
    profileName,
    configuration: () => cfg,
    warn: windowWarning(window.webContents.id),
    ports: windowSessionPorts(window.webContents, permissions)
  });
  registerWindowEvents(window, rpc, execCommand, outputRouter);
  const deleteSessions = () => {
    outputRouter.closeAll();
    sessions.forEach((session, key) => {
      session.removeAllListeners();
      session.destroy();
      sessions.delete(key);
    });
  };
  // we reset the rpc channel only upon
  // subsequent refreshes (ie: F5)
  let i = 0;
  window.webContents.on('did-navigate', () => {
    if (i++) {
      deleteSessions();
    }
  });

  registerWindowDrops(window.webContents, rpc, process.platform, (warning) =>
    console.warn('[Window] Refused dropped link', warning)
  );

  // expose internals to extension authors
  window.rpc = rpc;
  window.sessions = sessions;

  const load = () => {
    app.plugins.onWindow(window);
  };

  // load plugins
  load();

  const pluginsUnsubscribe = app.plugins.subscribe((err: any) => {
    if (!err) {
      load();
      window.webContents.send('plugins change');
      updateBackgroundColor();
    }
  });

  // Keep track of focus time of every window, to figure out
  // which one of the existing window is the last focused.
  // Works nicely even if a window is closed and removed.
  const updateFocusTime = () => {
    window.focusTime = process.uptime();
  };

  window.on('focus', () => {
    updateFocusTime();
  });

  // the window can be closed by the browser process itself
  window.clean = () => {
    app.config.winRecord(window);
    rpc.destroy();
    deleteSessions();
    cfgUnsubscribe();
    pluginsUnsubscribe();
  };
  // Ensure focusTime is set on window open. The focus event doesn't
  // fire from the dock (see bug #583)
  updateFocusTime();

  return window;
}
