/** @file Creates and manages the main application window. */
import type {DesktopWindowOpenBinding} from '../desktop-opens';
import type {WindowLaunchFailureFactory} from '../launch-failure';
import type {DesktopSshLaunchPortFactory} from '../desktop-ssh-launch';
import {URL, fileURLToPath} from 'node:url';

import {app, BrowserWindow, shell, Menu} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';

import {enable as remoteEnable} from '@electron/remote/main';
import isDev from 'electron-is-dev';
import {v4 as uuidv4} from 'uuid';
import {parseSessionExtraOptions, InvalidSessionExtraOptionsError} from './session-options';
import {createWindowOptions, launchWorkingDirectory, preservedWorkingDirectory} from './window-setup';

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
type SessionOptions = ConstructorParameters<typeof Session>[0] & Omit<sessionExtraOptions, 'profile'>;
type WindowActivationPorts = Readonly<{
  opens: DesktopWindowOpenBinding;
  createSshLaunchPort: DesktopSshLaunchPortFactory;
  createLaunchFailureReporter: WindowLaunchFailureFactory;
  sessionRuntime: Readonly<{argv: readonly string[]; platform: string}>;
}>;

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

function registerWindowGeometry(window: BrowserWindow, rpc: ReturnType<typeof createRPC>) {
  rpc.on('unmaximize', () => {
    window.unmaximize();
  });
  rpc.on('maximize', () => {
    window.maximize();
  });
  rpc.on('minimize', () => {
    window.minimize();
  });
  // pass on the full screen events from the window to react
  rpc.win.on('enter-full-screen', () => {
    rpc.emit('enter full screen');
  });
  rpc.win.on('leave-full-screen', () => {
    rpc.emit('leave full screen');
  });
  // Keep track of focus time of every window, to figure out
  // which one of the existing window is the last focused.
  // Works nicely even if a window is closed and removed.
  const updateFocusTime = () => {
    window.focusTime = process.uptime();
  };

  window.on('focus', updateFocusTime);

  // Ensure focusTime is set on window open. The focus event doesn't
  // fire from the dock (see bug #583)
  updateFocusTime();

  // Same deal as above, grabbing the window titlebar when the window
  // is maximized on Windows results in unmaximize, without hitting any
  // app buttons
  const onGeometryChange = () => rpc.emit('windowGeometry change', {isMaximized: window.isMaximized()});
  window.on('maximize', onGeometryChange);
  window.on('unmaximize', onGeometryChange);
  window.on('minimize', onGeometryChange);
  window.on('restore', onGeometryChange);

  window.on('move', () => {
    const position = window.getPosition();
    rpc.emit('move', {bounds: {x: position[0], y: position[1]}});
  });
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

function createProfileWindow(options_: BrowserWindowConstructorOptions, cfg: configOptions, profileName: string) {
  const classOpts = Object.assign({uid: uuidv4()});
  app.plugins.decorateWindowClass(classOpts);
  const window = new BrowserWindow(app.plugins.getDecoratedBrowserOptions(createWindowOptions(cfg, options_)));
  window.profileName = profileName;
  remoteEnable(window.webContents);
  window.uid = classOpts.uid;
  app.plugins.onWindowClass(window);
  window.uid = classOpts.uid;
  return window;
}

function createSession(options: SessionOptions): Session {
  const DecoratedSession = decorateSessionClass(Session);
  return new DecoratedSession(options);
}

/**
 * Creates a window and the RPC server that serves it.
 *
 * @param options_ - The window constructor options the caller chose.
 * @param cfg - The decorated configuration for the window's profile.
 * @param execCommand - The dispatcher the window and its menus send commands to.
 * @param markerSink - Receives the renderer markers; it discards them outside
 *   the lane and writes them when the lane started this process.
 * @param outputDependencies - Keep services out of options exposed to plug-ins.
 * @param opens - The process queue for desktop activations.
 * @param fn - Runs once the window exists, before it is returned.
 * @param profileName - The profile whose configuration the window uses.
 * @returns The window, ready to load its page.
 *
 * Example: newWindow({width, height}, cfg, execCommand, silentMarkerSink, {diagnostics}, activation).
 */
export function newWindow(
  options_: BrowserWindowConstructorOptions,
  cfg: configOptions,
  execCommand: CommandDispatcher,
  markerSink: E2EMarkerSink,
  outputDependencies: WindowOutputDependencies,
  activation: WindowActivationPorts,
  fn?: (win: BrowserWindow) => void,
  profileName: string = getDefaultProfile()
): BrowserWindow {
  const window = createProfileWindow(options_, cfg, profileName);
  const rpc = createRPC(window, markerSink);
  const sessions = new Map<string, Session>();
  const reportLaunchFailure = activation.createLaunchFailureReporter({
    rpc,
    hasLiveSession: () => sessions.size > 0,
    startLocalSession: () => addLocalSession({})
  });
  const outputRouter = createOutputRouter(rpc, outputDependencies);

  const {configuration, updateBackgroundColor, cfgUnsubscribe} = subscribeToProfile(window, profileName, cfg);
  const sshLaunchPort = activation.createSshLaunchPort({
    createOptions: () => createSessionOptions(),
    createSession,
    attachSession: attachPreparedSession,
    failed: reportLaunchFailure
  });
  const deliver = activation.opens.bind(window, sshLaunchPort, fn, (win) => {
    win.rpc.emit('termgroup add req', {});
  });
  rpc.on('init', () => {
    window.show();
    updateBackgroundColor();

    deliver();
    fetchNotifications(window);
    if (isDev) {
      console.log('ignoring auto updates during dev');
    } else {
      updater(window);
    }
  });

  function createSessionOptions(extraOptions: sessionExtraOptions = {}): SessionOptions {
    const uid = uuidv4();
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

  function attachPreparedSession(session: Session, options: SessionOptions) {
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

  function addLocalSession(extraOptions: sessionExtraOptions) {
    try {
      const options = createSessionOptions(extraOptions);
      attachPreparedSession(createSession(options), options);
    } catch (error) {
      if (error instanceof InvalidSessionExtraOptionsError) {
        rpc.emit('add notification', {
          text: `Unable to create session: ${error.message}`,
          url: '',
          dismissable: true
        });
        return;
      }

      throw error;
    }
  }
  rpc.on('new', (options) => addLocalSession(options));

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
