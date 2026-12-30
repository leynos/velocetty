/** @file Creates and manages the main application window. */
import {terminalLinks} from '../utils/terminal-links';
import {externalLinkTarget} from './external-link-target';
import {registerWindowDrops} from './window-drops';
import {createSessionInputHandler} from './session-input';
import {windowSessionPorts} from './window-session-ports';

import {app, BrowserWindow, clipboard, shell, Menu} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';

import {pasteItemId, windowsPasteHandler} from '../menus/menus/paste-menu-item';
import {enable as remoteEnable} from '@electron/remote/main';
import isDev from 'electron-is-dev';
import {parseSessionExtraOptions} from './session-options';
import {registerWindowGeometry, windowLifecycle, registerLocalSessions} from './window-events';
import {bindWindowActivation, prepareWindowRuntime} from './window-activation';
import type {
  PreparedWindowRuntime,
  WindowActivationPorts,
  WindowCreationPorts,
  WindowSessionOptions
} from './window-activation';
import {icon} from '../config/paths';
import {createWindowOptions} from './window-options';
import {launchWorkingDirectory, preservedWorkingDirectory} from './window-setup';

import type {sessionExtraOptions} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';
import {asCommandId, asProfileId, asRendererUid, asSessionId} from '../utils/shared-ids';
import type {CommandDispatcher} from '../commands';
import {getDefaultProfile} from '../config';
import type {E2EMarkerSink} from '../config/e2e-marker-sink';
import fetchNotifications from '../notifications';
import notify from '../notify';
import {decorateSessionOptions, decorateSessionClass} from '../plugins';
import createRPC from '../rpc';
import Session from '../session';
import {SessionOutputRouter} from '../session-output-router';
import type {BackpressureDiagnosticsPort} from '../runtime/output-diagnostics';
import updater from '../updater';
import {setRendererType, unsetRendererType} from '../utils/renderer-utils';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';

import {readPaneMenu} from './pane-menu';
import contextMenuTemplate from './contextmenu';

/** Supplies output services for a window without coupling the window to their owner. */
export type WindowOutputDependencies = Readonly<{diagnostics: BackpressureDiagnosticsPort}>;
/** Bind captured link actions and route browser failures to the requesting window. */
function registerLinkHandlers(
  window: BrowserWindow,
  rpc: ReturnType<typeof createRPC>,
  execCommand: CommandDispatcher
) {
  const links = terminalLinks(
    (url) => shell.openExternal(url),
    (reason) => {
      console.warn('terminal-link', reason);
      if (reason === 'renderer-popup-denied') return;
      rpc.emit('add notification', {text: 'Unable to open external link', url: null, dismissable: true});
    }
  );
  rpc.on('open external', ({url}) => links.openExternal({url}));
  rpc.on('open context menu', (request) => {
    const {selection} = request;
    const link = 'link' in request ? request.link : undefined;
    const {sendTo} = readPaneMenu(request, (move) => rpc.emit('move pane', move));
    const capturedLink = externalLinkTarget(link);
    if (link != null && !capturedLink) console.warn('terminal-link', 'invalid-target');
    const items = contextMenuTemplate(
      selection,
      execCommand,
      (text) => clipboard.writeText(text),
      capturedLink ? {target: capturedLink, invoke: (command) => rpc.emit('invoke link command', command)} : undefined
    );
    Menu.buildFromTemplate([...sendTo, ...items]).popup({window});
  });
  return links;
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

function subscribeToProfile(window: BrowserWindow, profileName: string, cfg: configOptions) {
  const updateBackgroundColor = () => {
    const cfg_ = app.plugins.getDecoratedConfig(profileName);
    window.setBackgroundColor(toElectronBackgroundColor(cfg_.backgroundColor || '#000'));
  };

  const cfgUnsubscribe = app.config.subscribe(() => {
    const cfg_ = app.plugins.getDecoratedConfig(profileName);

    window.webContents.send('config change');

    // notify user that shell changes require new sessions
    if (cfg_.shell !== cfg.shell || JSON.stringify(cfg_.shellArgs) !== JSON.stringify(cfg.shellArgs)) {
      notify('Shell configuration changed!', 'Open a new tab or window to start using the new shell');
    }

    updateBackgroundColor();

    cfg = cfg_;
  });

  return {configuration: () => cfg, updateBackgroundColor, cfgUnsubscribe};
}

function createProfileWindow(
  options_: BrowserWindowConstructorOptions,
  cfg: configOptions,
  profileName: string,
  runtime: PreparedWindowRuntime
) {
  const classOpts = Object.assign({uid: runtime.windowId});
  app.plugins.decorateWindowClass(classOpts);
  const options = createWindowOptions(cfg, options_, {platform: process.platform, debug: runtime.debug, isDev, icon});
  const window = new BrowserWindow(app.plugins.getDecoratedBrowserOptions(options));
  window.profileName = profileName;
  remoteEnable(window.webContents);
  if (process.platform === 'win32') {
    window.webContents.on(
      'before-input-event',
      windowsPasteHandler(
        () => Menu.getApplicationMenu()?.getMenuItemById(pasteItemId),
        () => window.webContents.paste()
      )
    );
  }

  window.uid = classOpts.uid;
  app.plugins.onWindowClass(window);
  window.uid = classOpts.uid;
  return window;
}

function createSession(options: WindowSessionOptions): Session {
  const DecoratedSession = decorateSessionClass(Session);
  return new DecoratedSession(options);
}

type NewWindowOptions = Readonly<{
  windowOptions: BrowserWindowConstructorOptions;
  cfg: configOptions;
  execCommand: CommandDispatcher;
  markerSink: E2EMarkerSink;
  outputDependencies: WindowOutputDependencies;
  activation: WindowActivationPorts;
  runtime: WindowCreationPorts;
  onCreated?: (win: BrowserWindow) => void;
  profileName?: string;
}>;

/** Creates a window and its RPC server. Example: newWindow({windowOptions, cfg, ...ports}). */
export function newWindow(options: NewWindowOptions): BrowserWindow {
  const {
    windowOptions,
    cfg,
    execCommand,
    markerSink,
    outputDependencies,
    activation,
    runtime: runtimePorts,
    onCreated,
    profileName = getDefaultProfile()
  } = options;
  const runtime = prepareWindowRuntime(runtimePorts);
  const window = createProfileWindow(windowOptions, cfg, profileName, runtime);
  const rpc = createRPC(window, markerSink);
  const sessions = new Map<string, Session>();
  const outputRouter = createOutputRouter(rpc, outputDependencies);

  const {configuration, updateBackgroundColor, cfgUnsubscribe} = subscribeToProfile(window, profileName, cfg);
  const addLocalSession = registerLocalSessions(rpc, (extraOptions) => {
    const prepared = createSessionOptions(extraOptions);
    attachPreparedSession(createSession(prepared), prepared);
  });

  bindWindowActivation({
    window,
    rpc,
    activation: {
      launch: activation,
      sessions: {
        sessionRuntime: activation.sessionRuntime,
        readLiveSessionCount: () => sessions.size,
        startLocalSession: () => addLocalSession({}),
        createSessionOptions,
        createSession,
        attachSession: attachPreparedSession
      },
      lifecycle: windowLifecycle(window, {updateBackgroundColor, fetchNotifications, updater, isDev}),
      callbacks: {
        initial: onCreated,
        defaultSession: (win) => win.rpc.emit('termgroup add req', {})
      }
    }
  });

  function createSessionOptions(extraOptions: sessionExtraOptions = {}): WindowSessionOptions {
    const uid = runtime.createIdentifier();
    const extraOptionsFiltered = parseSessionExtraOptions(extraOptions);

    const profile = extraOptionsFiltered.profile || profileName;
    const activeSession = extraOptionsFiltered.activeUid ? sessions.get(extraOptionsFiltered.activeUid) : undefined;
    const cwd = preservedWorkingDirectory(configuration(), activeSession, profile);
    const profileCfg = app.plugins.getDecoratedConfig(profile);
    const workingDirectory = launchWorkingDirectory(
      profileCfg.workingDirectory,
      activation.sessionRuntime.argv,
      activation.sessionRuntime.platform
    );

    // remove the rows and cols, the wrong value of them will break layout when init create
    const defaultOptions = Object.assign(
      {
        cwd: cwd || workingDirectory,
        splitDirection: undefined,
        shell: profileCfg.shell,
        shellArgs: [...profileCfg.shellArgs]
      },
      extraOptionsFiltered,
      {
        profile: asProfileId(extraOptionsFiltered.profile || profileName),
        uid: asSessionId(uid)
      }
    );
    return decorateSessionOptions(defaultOptions);
  }

  function attachPreparedSession(session: Session, options: WindowSessionOptions) {
    sessions.set(options.uid, session);
    outputRouter.attach(options.uid, session);
    rpc.emit('session add', {
      rows: options.rows,
      cols: options.cols,
      uid: asSessionId(options.uid),
      splitDirection: options.splitDirection,
      shell: session.shell,
      pid: session.pty ? session.pty.pid : null,
      activeUid: options.activeUid ? asSessionId(options.activeUid) : undefined,
      profile: asProfileId(options.profile)
    });

    session.on('exit', () => {
      rpc.emit('session exit', {uid: asSessionId(options.uid)});
      unsetRendererType(asRendererUid(options.uid));
      sessions.delete(options.uid);
    });
  }

  rpc.on('exit', ({uid}) => {
    const session = sessions.get(uid);
    if (session) {
      session.exit();
    }
  });
  rpc.on('resize', ({uid, cols, rows}) => {
    const session = sessions.get(uid);
    if (session) {
      session.resize({cols, rows});
    }
  });
  rpc.on('data', createSessionInputHandler({sessions, ...windowSessionPorts().input}));
  rpc.on('info renderer', ({uid, type, reason, runtimeMetrics}) => {
    // Used in the "About" dialog
    setRendererType(asRendererUid(uid), type, reason, runtimeMetrics);
  });
  const links = registerLinkHandlers(window, rpc, execCommand);
  rpc.on('open hamburger menu', ({x, y}) => {
    Menu.getApplicationMenu()?.popup({x: Math.ceil(x), y: Math.ceil(y)});
  });
  window.on('closed', () => outputRouter.closeAll());
  registerWindowGeometry(window, rpc);
  rpc.on('close', () => {
    window.close();
  });
  rpc.on('command', (command) => {
    // Focus may have moved while the renderer's request was in flight.
    const target = command === 'window:preferences' ? window : BrowserWindow.getFocusedWindow();
    execCommand(asCommandId(command), target ?? undefined);
  });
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

  registerWindowDrops(window.webContents, rpc, {
    platform: process.platform,
    warn: (warning) => console.warn('terminal-drop', warning),
    denyPopup: links.denyPopup
  });

  // expose internals to extension authors
  window.rpc = rpc;
  window.sessions = sessions;

  const load = () => {
    app.plugins.onWindow(window);
  };

  load();

  const pluginsUnsubscribe = app.plugins.subscribe((err: any) => {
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
  return window;
}
