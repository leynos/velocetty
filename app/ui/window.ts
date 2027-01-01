/**
 * @file Create and manage the main application window.
 * `terminal-links.ts` wires browser handoff and popup denial, while
 * `terminal-drop.ts` separately forwards supported `will-navigate` drops.
 */
import {existsSync} from 'node:fs';
import path from 'node:path';

import {app, BrowserWindow, shell, Menu} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';

import {enable as remoteEnable} from '@electron/remote/main';
import isDev from 'electron-is-dev';
import {getWorkingDirectoryFromPID} from 'native-process-working-directory';
import {v4 as uuidv4} from 'uuid';
import {z} from 'zod';

import {terminalLinks} from '../utils/terminal-links';
import {terminalDrop} from '../utils/terminal-drop';
import type {sessionExtraOptions} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';
import {asCommandId, asProfileId, asRendererUid, asSessionId} from '../utils/shared-ids';
import type {CommandDispatcher} from '../commands';
import {getDefaultProfile} from '../config';
import type {E2EMarkerSink} from '../config/e2e-marker-sink';
import {icon, homeDirectory} from '../config/paths';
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
import {
  launchWorkingDirectory as selectLaunchDirectory,
  preservedWorkingDirectory as selectPreservedDirectory
} from '../utils/session-working-directory';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';

import contextMenuTemplate from './contextmenu';
import {externalLinkTarget} from './external-link-target';

class InvalidSessionExtraOptionsError extends Error {
  readonly code = 'INVALID_SESSION_EXTRA_OPTIONS';

  constructor(message: string) {
    super(message);
    this.name = 'InvalidSessionExtraOptionsError';
  }
}

/** Supplies output services for a window without coupling the window to their owner. */
export type WindowOutputDependencies = Readonly<{diagnostics: BackpressureDiagnosticsPort}>;

const sessionExtraOptionsSchema: z.ZodType<sessionExtraOptions> = z
  .object({
    cwd: z.string().optional(),
    splitDirection: z.enum(['HORIZONTAL', 'VERTICAL']).optional(),
    activeUid: z.string().transform(asSessionId).nullable().optional(),
    isNewGroup: z.boolean().optional(),
    rows: z.number().optional(),
    cols: z.number().optional(),
    shell: z.string().optional(),
    shellArgs: z.array(z.string()).optional(),
    profile: z.string().transform(asProfileId).optional()
  })
  .strict();

const parseSessionExtraOptions = (payload: sessionExtraOptions = {}): sessionExtraOptions => {
  const parsed = sessionExtraOptionsSchema.safeParse(payload);
  if (parsed.success) return parsed.data;

  const [issue] = parsed.error.issues;
  if (issue.code === 'unrecognized_keys') {
    throw new InvalidSessionExtraOptionsError(`Session option "${issue.keys.join(', ')}" is not supported.`);
  }

  if (issue.path.length > 0) {
    throw new InvalidSessionExtraOptionsError(`Session option "${String(issue.path[0])}" is invalid: ${issue.message}`);
  }

  throw new InvalidSessionExtraOptionsError('Session options payload must be an object.');
};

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
    webPreferences: {
      nodeIntegration: true,
      navigateOnDragDrop: true,
      contextIsolation: false
    },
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

/** Resolves the launch directory after platform argument normalization. Example: launchWorkingDirectory(cfg.workingDirectory). */
function launchWorkingDirectory(configuredDirectory: string | undefined): string {
  return selectLaunchDirectory(
    {argument: process.argv[1], platform: process.platform, configuredDirectory, homeDirectory},
    path
  );
}

/** Carries a matching pane's valid directory into a new session. Example: preservedWorkingDirectory(cfg, active, profile). */
function preservedWorkingDirectory(cfg: configOptions, active: Session | undefined, profile: string): string {
  return selectPreservedDirectory(
    {preserveCWD: cfg.preserveCWD, active, profile},
    {
      isAbsolute: path.isAbsolute,
      exists: existsSync,
      read: getWorkingDirectoryFromPID,
      reportReadError: (error) => console.error(error)
    }
  );
}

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
  rpc.on('open context menu', ({selection, link}) => {
    const capturedLink = externalLinkTarget(link);
    if (link != null && !capturedLink) console.warn('terminal-link', 'invalid-target');
    Menu.buildFromTemplate(
      contextMenuTemplate(selection, execCommand, capturedLink ?? undefined, (command) =>
        rpc.emit('invoke link command', command)
      )
    ).popup({window});
  });
  return links;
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
 * @param fn - Runs once the window exists, before it is returned.
 * @param profileName - The profile whose configuration the window uses.
 * @returns The window, ready to load its page.
 *
 * @example
 * ```ts
 * newWindow({width, height}, cfg, execCommand, silentMarkerSink, {diagnostics});
 * ```
 */
export function newWindow(
  options_: BrowserWindowConstructorOptions,
  cfg: configOptions,
  execCommand: CommandDispatcher,
  markerSink: E2EMarkerSink,
  outputDependencies: WindowOutputDependencies,
  fn?: (win: BrowserWindow) => void,
  profileName: string = getDefaultProfile()
): BrowserWindow {
  const classOpts = Object.assign({uid: uuidv4()});
  app.plugins.decorateWindowClass(classOpts);

  const window = new BrowserWindow(app.plugins.getDecoratedBrowserOptions(createWindowOptions(cfg, options_)));

  window.profileName = profileName;

  // Enable remote module on this window
  remoteEnable(window.webContents);

  window.uid = classOpts.uid;

  app.plugins.onWindowClass(window);
  window.uid = classOpts.uid;

  const rpc = createRPC(window, markerSink);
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

  rpc.on('init', () => {
    window.show();
    updateBackgroundColor();

    // If no callback is passed to createWindow,
    // a new session will be created by default.
    if (!fn) {
      fn = (win: BrowserWindow) => {
        win.rpc.emit('termgroup add req', {});
      };
    }

    // app.windowCallback is the createWindow callback
    // that can be set before the 'ready' app event
    // and createWindow definition. It's executed in place of
    // the callback passed as parameter, and deleted right after.
    (app.windowCallback || fn)(window);
    app.windowCallback = undefined;
    fetchNotifications(window);
    // auto updates
    if (isDev) {
      console.log('ignoring auto updates during dev');
    } else {
      updater(window);
    }
  });

  function createSession(extraOptions: sessionExtraOptions = {}) {
    const uid = uuidv4();
    const extraOptionsFiltered = parseSessionExtraOptions(extraOptions);

    const profile = extraOptionsFiltered.profile || profileName;
    const activeSession = extraOptionsFiltered.activeUid ? sessions.get(extraOptionsFiltered.activeUid) : undefined;
    const cwd = preservedWorkingDirectory(cfg, activeSession, profile);
    const profileCfg = app.plugins.getDecoratedConfig(profile);
    const workingDirectory = launchWorkingDirectory(profileCfg.workingDirectory);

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
    const options = decorateSessionOptions(defaultOptions);
    const DecoratedSession = decorateSessionClass(Session);
    const session = new DecoratedSession(options);
    sessions.set(uid, session);
    return {session, options};
  }

  rpc.on('new', (extraOptions) => {
    try {
      const {session, options} = createSession(extraOptions);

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
  });

  rpc.on('exit', ({uid}) => {
    const session = sessions.get(uid);
    if (session) {
      session.exit();
    }
  });
  rpc.on('unmaximize', () => {
    window.unmaximize();
  });
  rpc.on('maximize', () => {
    window.maximize();
  });
  rpc.on('minimize', () => {
    window.minimize();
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
  const links = registerLinkHandlers(window, rpc, execCommand);
  const drop = terminalDrop((data) => rpc.emit('session data send', data));
  rpc.on('open hamburger menu', ({x, y}) => {
    Menu.getApplicationMenu()?.popup({x: Math.ceil(x), y: Math.ceil(y)});
  });
  // Same deal as above, grabbing the window titlebar when the window
  // is maximized on Windows results in unmaximize, without hitting any
  // app buttons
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
  rpc.on('close', () => {
    window.close();
  });
  rpc.on('command', (command) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    execCommand(asCommandId(command), focusedWindow!);
  });
  // pass on the full screen events from the window to react
  rpc.win.on('enter-full-screen', () => {
    rpc.emit('enter full screen');
  });
  rpc.win.on('leave-full-screen', () => {
    rpc.emit('leave full screen');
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

  // Only direct navigation retains the legacy drop path.
  window.webContents.on('will-navigate', drop.navigate);
  window.webContents.setWindowOpenHandler(links.denyPopup);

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
