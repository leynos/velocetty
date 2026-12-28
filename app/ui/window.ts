/** @file Creates and manages the main application window. */
import {URL, fileURLToPath} from 'node:url';

import {app, BrowserWindow, shell, Menu} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';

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
import {clock} from '../utils/clock';
import {recordInputSendToWriteLatency, setRendererType, unsetRendererType} from '../utils/renderer-utils';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';

import contextMenuTemplate from './contextmenu';

/** Supplies output services for a window without coupling the window to their owner. */
export type WindowOutputDependencies = Readonly<{diagnostics: BackpressureDiagnosticsPort}>;
const handleDroppedURL = (url: string) => {
  const protocol = new URL(url).protocol;
  if (protocol === 'file:') {
    const path = fileURLToPath(url);
    return {uid: null, data: path, escaped: true};
  }
  if (protocol === 'http:' || protocol === 'https:') {
    return {uid: null, data: url};
  }
};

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
  rpc.on('data', ({uid, data, escaped, inputSentAtMs}) => {
    if (!uid) {
      return;
    }

    const session = sessions.get(uid);
    if (session) {
      let payload = data;
      if (escaped) {
        payload = session.shell?.endsWith('cmd.exe')
          ? `"${data}"` // This is how cmd.exe does it
          : `'${data.replaceAll("'", `'\\''`)}'`; // Inside a single-quoted string nothing is interpreted
      }
      const writeTimestampMs = clock.now();

      session.write(payload);
      if (inputSentAtMs !== undefined) {
        recordInputSendToWriteLatency(asRendererUid(uid), writeTimestampMs - inputSentAtMs);
      }
    }
  });
  rpc.on('info renderer', ({uid, type, reason, runtimeMetrics}) => {
    // Used in the "About" dialog
    setRendererType(asRendererUid(uid), type, reason, runtimeMetrics);
  });
  rpc.on('open external', ({url}) => {
    void shell.openExternal(url);
  });
  rpc.on('open context menu', (selection) => {
    Menu.buildFromTemplate(contextMenuTemplate(selection, execCommand)).popup({window});
  });
  rpc.on('open hamburger menu', ({x, y}) => {
    Menu.getApplicationMenu()?.popup({x: Math.ceil(x), y: Math.ceil(y)});
  });
  window.on('closed', () => outputRouter.closeAll());
  registerWindowGeometry(window, rpc);
  rpc.on('close', () => {
    window.close();
  });
  rpc.on('command', (command) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    execCommand(asCommandId(command), focusedWindow!);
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

  // If file is dropped onto the terminal window, navigate and new-window events are prevented
  // and it's path is added to active session.
  window.webContents.on('will-navigate', (event, url) => {
    const data = handleDroppedURL(url);
    if (data) {
      event.preventDefault();
      rpc.emit('session data send', data);
    }
  });
  window.webContents.setWindowOpenHandler(({url}) => {
    const data = handleDroppedURL(url);
    if (data) {
      rpc.emit('session data send', data);
      return {action: 'deny'};
    }
    return {action: 'allow'};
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
