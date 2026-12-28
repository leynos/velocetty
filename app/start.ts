/** @file Starts the Electron main process after command-line diagnostics. */
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {registerWindowBootstrap, windowBootstrapPorts} from './window-bootstrap';
import {createRendererDocumentRegistry} from './renderer-requests';

import {app, BrowserWindow, Menu, clipboard, ipcMain, screen} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';
import isDev from 'electron-is-dev';
import {gitDescribe} from 'git-describe';
import {installDevExtensions} from './dev-extensions';

import {createCommandTable, createReloadableDispatcher, type CommandDispatcher} from './commands';
import * as config from './config';
import type {E2EMarkerSink} from './config/e2e-marker-sink';
import * as AppMenu from './menus/menu';
import * as plugins from './plugins';
import {getGoldenPathNotificationMessage} from './runtime/golden-path-message';
import {newWindow} from './ui/window';
import type {configOptions} from '@shared/types/config';
import {BackpressureDiagnostics} from './runtime/output-diagnostics';
import {installCLI} from './utils/cli-install';
import {configureSshProtocolClient} from './utils/ssh-protocol-client';
import {configureGpuMode} from './utils/configure-gpu';
import * as systemContextMenu from './utils/system-context-menu';
import * as windowUtils from './utils/window-utils';

// Configuration is already initialized by the entry point, `index.mts`, which
// runs `config.setup()` before importing this module. It cannot be done here:
// the import above of `./plugins` evaluates that module's body, and its body
// reads the plugin lists from the configuration.

import {randomUUID} from 'node:crypto';

import {createClipboardAdapter, registerClipboardIpcHandlers} from './clipboard';
import {linuxForeground} from './utils/linux-foreground';
import {cfgPath} from './config/paths';
import {configWriteState} from './config/config-write-state';
import {requestSettingsSurface} from './settings/open-request';
import {registerSettingsIpcHandlers} from './settings/settings-ipc';
import {createConfiguredSettingsService} from './settings/settings-composition';
import type {DesktopWindowOpenBinding} from './desktop-opens';
import type {OpenPermissionStore} from './open-permissions';
import type {DesktopSshLaunchPortFactory} from './desktop-ssh-launch';
import type {WindowLaunchFailureFactory} from './launch-failure';

import type {ConfigWriterRuntime} from './config/config-writer-composition';
import type {ConfigFileSystemPort} from './config/config-file-writer';

const windowSet = new Set<BrowserWindow>();
const rendererDocuments = createRendererDocumentRegistry();
const ownsDocument = rendererDocuments.ownsDocument;

// Register before any window loads so renderers can paste from first paint.
registerClipboardIpcHandlers(ipcMain, ownsDocument, {
  clipboard: createClipboardAdapter(clipboard),
  windowFromWebContents: (sender) => BrowserWindow.fromWebContents(sender),
  platform: process.platform,
  foregroundExecutable: linuxForeground
});
plugins.registerPluginIpcHandlers(ipcMain, ownsDocument);

/** The one log adapter for the settings service, so every bounded line reaches the same sink. */
const logSettingsLine = (message: string): void => console.error(message);

// expose to plugins
app.config = config;
app.plugins = plugins;
app.getWindows = () => new Set(windowSet); // return a clone

// function to retrieve the last focused window in windowSet;
// added to app object in order to expose it to plugins.
app.getLastFocusedWindow = () => {
  if (windowSet.size === 0) {
    return null;
  }
  const firstWindow = windowSet.values().next().value;
  if (!firstWindow) {
    return null;
  }
  let lastWindow = firstWindow;
  for (const win of windowSet) {
    if (win.focusTime > lastWindow.focusTime) {
      lastWindow = win;
    }
  }
  return lastWindow;
};

configureGpuMode(app);

if (isDev) {
  console.log('running in dev mode');

  // Override default appVersion which is set from package.json
  gitDescribe({customArguments: ['--tags']}, (error: any, gitInfo: {raw: string}) => {
    if (!error) {
      app.setVersion(gitInfo.raw);
    }
  });
} else {
  console.log('running in prod mode');
}

const url = pathToFileURL(path.resolve(app.getAppPath(), 'index.html')).href;
console.log('electron will open', url);

/** Composes main-process output reporting at startup. Example: createBackpressureDiagnostics(). */
function createBackpressureDiagnostics(): BackpressureDiagnostics {
  return new BackpressureDiagnostics({
    config: {debugEnabled: process.env.VELOCETTY_OUTPUT_DEBUG === '1'},
    now: () => performance.now(),
    info: (event) => console.info('[terminal-output]', event),
    warn: (event) => console.warn('[terminal-output]', event),
    debug: (event) => console.debug('[terminal-output]', event)
  });
}

/** Captures the process adapters used by configuration writes. Example: createConfigWriterRuntime(). */
function createConfigWriterRuntime(): ConfigWriterRuntime {
  return {
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    platform: process.platform,
    processId: () => process.pid,
    newWriteToken: () => randomUUID(),
    revision: {
      nextRevision: configWriteState.nextRevision,
      currentRevision: configWriteState.currentRevision,
      recordWrittenText: configWriteState.recordWrittenText
    }
  };
}

/** Shares the startup writer across plugins and settings. Example: configureSettingsRuntime(fileSystem). */
function configureSettingsRuntime(fileSystem: ConfigFileSystemPort): void {
  // The settings tab and the plugin runtime share the port the config root
  // already watches and sweeps through. The process-supplied writer values
  // live at this outermost root, so every composition receives them as
  // parameters rather than importing the module-level state.
  const configWriterRuntime = createConfigWriterRuntime();
  plugins.configurePluginRuntime({configFilePath: cfgPath, fileSystem, writerRuntime: configWriterRuntime});
  // Persist the runtime plugin defaults here, at start-up, rather than from a
  // query getter: a decorated-config read must not write to disk.
  plugins.ensureRuntimeDefaultsPersisted();
  registerSettingsIpcHandlers(
    createConfiguredSettingsService({
      configPath: cfgPath,
      fileSystem,
      getConfigDefaults: config.getConfigDefaults,
      getDefaultProfileName: config.getDefaultProfile,
      metrics: config.configMetrics,
      spans: config.configSpans,
      log: logSettingsLine,
      writerRuntime: configWriterRuntime
    }),
    ipcMain,
    ownsDocument
  );
}

/** Preserves dock activation and platform-specific application closure. Example: registerWindowLifecycle(createWindow). */
function registerWindowLifecycle(createWindow: () => BrowserWindow): void {
  // mac only. when the dock icon is clicked
  // and we don't have any active windows open,
  // we open one
  app.on('activate', () => {
    if (windowSet.size === 0) {
      createWindow();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

/** Installs the macOS dock action when supported. Example: installDockMenu(createWindow). */
function installDockMenu(createWindow: () => BrowserWindow): void {
  // If we're on Mac make a Dock Menu
  if (process.platform === 'darwin' && app.dock) {
    const dockMenu = Menu.buildFromTemplate([
      {
        label: 'New Window',
        click() {
          createWindow();
        }
      }
    ]);
    app.dock.setMenu(dockMenu);
  }
}

/** Reconciles the production SSH handler and CLI install. Example: configureProtocolClient(). */
function configureProtocolClient(): void {
  configureSshProtocolClient({
    isDev,
    getDefaultSSHApp: () => config.getConfig().defaultSSHApp,
    isDefaultProtocolClient: (scheme) => app.isDefaultProtocolClient(scheme),
    setAsDefaultProtocolClient: (scheme) => app.setAsDefaultProtocolClient(scheme),
    removeAsDefaultProtocolClient: (scheme) => app.removeAsDefaultProtocolClient(scheme),
    log: (message) => console.log(message),
    installCLI: (withNotification) => void installCLI(withNotification)
  });
}

type WindowPlacement = Readonly<{size?: [number, number]; position?: [number, number]}>;
type CreateWindow = (
  fn?: (win: BrowserWindow) => void,
  options?: WindowPlacement,
  profileName?: string
) => BrowserWindow;

/** Places a new window beside the focused window when the requested bounds fit. */
function createWindowBounds(options: WindowPlacement, cfg: configOptions): BrowserWindowConstructorOptions {
  const winSet = config.getWin();
  let [startX, startY] = winSet.position;
  const [width, height] = options.size ?? cfg.windowSize ?? winSet.size;
  const focusedWindow = BrowserWindow.getFocusedWindow() || app.getLastFocusedWindow();

  if (options.position !== undefined) {
    [startX, startY] = options.position;
  } else if (focusedWindow) {
    const points = focusedWindow.getPosition();
    const currentScreen = screen.getDisplayNearestPoint({x: points[0], y: points[1]});
    const biggestX = points[0] + 100 + width - currentScreen.bounds.x;
    const biggestY = points[1] + 100 + height - currentScreen.bounds.y;
    startX = biggestX > currentScreen.size.width ? 50 : points[0] + 34;
    startY = biggestY > currentScreen.size.height ? 50 : points[1] + 34;
  }

  if (!windowUtils.positionIsValid([startX, startY])) {
    [startX, startY] = config.windowDefaults.windowPosition;
  }
  return {width, height, x: startX, y: startY};
}

/** Window-scoped adapters installed by startup before the first window is built. */
type WindowActivationPorts = Pick<
  StartMainProcessOptions,
  'permissions' | 'opens' | 'createSshLaunchPort' | 'createLaunchFailureReporter' | 'sessionRuntime'
>;

/** Builds the process-owned window factory after its stable command dispatcher exists. */
function createWindowFactory(
  markerSink: E2EMarkerSink,
  diagnostics: BackpressureDiagnostics,
  execCommand: CommandDispatcher,
  {permissions, opens, createSshLaunchPort, createLaunchFailureReporter, sessionRuntime}: WindowActivationPorts
): CreateWindow {
  return function createWindow(
    fn?: (win: BrowserWindow) => void,
    options: WindowPlacement = {},
    profileName: string = config.getDefaultProfile()
  ): BrowserWindow {
    const cfg = plugins.getDecoratedConfig(profileName);
    const window = newWindow(
      createWindowBounds(options, cfg),
      cfg,
      {
        execCommand,
        markerSink,
        outputDependencies: {diagnostics},
        ownsDocument,
        permissions,
        opens,
        createSshLaunchPort,
        createLaunchFailureReporter,
        sessionRuntime
      },
      fn,
      profileName
    );
    windowSet.add(window);
    rendererDocuments.registerRenderer(window.webContents, url);
    void window.loadURL(url);
    window.on('close', () => {
      window.clean();
      windowSet.delete(window);
    });
    return window;
  };
}

/** Builds the command table against the current profile list and startup adapters. */
function buildMainCommandTable(createWindow: CreateWindow, markerSink: E2EMarkerSink) {
  return createCommandTable({
    addSystemContextMenu: systemContextMenu.add,
    getGoldenPathMessage: getGoldenPathNotificationMessage,
    installCLI: () => void installCLI(true),
    isHamburgerMenuEnabled: () =>
      process.platform !== 'darwin' && ['', true].includes(config.getConfig().showHamburgerMenu),
    markerSink,
    openConfig: () => void config.openConfig(),
    openSettingsWindow: () => {
      const created = createWindow();
      created.webContents.once('did-finish-load', () => requestSettingsSurface(created.rpc));
    },
    openWindow: (profileName) => createWindow(undefined, undefined, profileName),
    popupApplicationMenu: () => Menu.getApplicationMenu()?.popup({x: 25, y: 22}),
    profileNames: config.getConfig().profiles.map((profile) => profile.name),
    removeSystemContextMenu: systemContextMenu.remove,
    updatePlugins: plugins.updatePlugins
  });
}

/** Refreshes commands and installs the application menu whenever profiles change. */
function registerMainProcessMenus(
  createWindow: CreateWindow,
  commands: ReturnType<typeof createReloadableDispatcher>,
  execCommand: CommandDispatcher,
  markerSink: E2EMarkerSink
): void {
  const makeMenu = () => {
    commands.refresh(buildMainCommandTable(createWindow, markerSink));
    const menu = plugins.decorateMenu(AppMenu.createMenu(plugins.getLoadedPluginVersions, execCommand));
    installDockMenu(createWindow);
    Menu.setApplicationMenu(AppMenu.buildMenu(menu));
  };

  plugins.onApp(app);
  makeMenu();
  plugins.subscribe(plugins.onApp.bind(undefined, app));
  config.subscribe(makeMenu);
}

/** Completes startup after optional extensions have settled. */
function startReadyApplication(
  markerSink: E2EMarkerSink,
  diagnostics: BackpressureDiagnostics,
  windowPorts: WindowActivationPorts
): void {
  // Create the stable dispatcher first, then install its first table before a window loads.
  const commands = createReloadableDispatcher({});
  const execCommand = commands.dispatch;
  const createWindow = createWindowFactory(markerSink, diagnostics, execCommand, windowPorts);
  commands.refresh(buildMainCommandTable(createWindow, markerSink));

  windowPorts.opens.markWindowCreationReady(createWindow);
  createWindow();
  app.createWindow = createWindow;
  registerWindowLifecycle(createWindow);
  registerMainProcessMenus(createWindow, commands, execCommand, markerSink);
  configureProtocolClient();
}

/** What the shared start-up sequence supplies once the configuration is ready. */
export type StartMainProcessOptions = Readonly<{
  /**
   * Receives every marker the main process reports.
   *
   * The entry point chose it before start-up ran, so this module never reads
   * the lane's environment: a launch outside the lane supplies a sink that
   * discards every line.
   */
  readonly markerSink: E2EMarkerSink;
  /** The one file-system port the process shares; start-up created it. */
  readonly fileSystem: ConfigFileSystemPort;
  /** The process-owned permits shared by OS opens, bootstrap and sessions. */
  readonly opens: DesktopWindowOpenBinding;
  readonly permissions: OpenPermissionStore<BrowserWindow['webContents']>;
  readonly createSshLaunchPort: DesktopSshLaunchPortFactory;
  readonly createLaunchFailureReporter: WindowLaunchFailureFactory;
  readonly sessionRuntime: Readonly<{argv: readonly string[]; platform: NodeJS.Platform}>;
}>;

/**
 * Starts the main process: windows, menus, commands, and lifecycle wiring.
 *
 * Called by `startApplication` in `app/startup.mts` after the configuration is
 * initialized, because the modules this file imports read it during their own
 * evaluation. The marker sink arrives here as a parameter rather than from a
 * module-level channel, so the command table and every window it opens report
 * through the sink the entry point chose.
 *
 * @param options - The process-owned marker, file-system and permission ports.
 *
 * @example
 * ```ts
 * startMainProcess({markerSink: silentMarkerSink, fileSystem, permissions, opens, createSshLaunchPort, createLaunchFailureReporter, sessionRuntime});
 * ```
 */
export const startMainProcess = ({
  markerSink,
  fileSystem,
  permissions,
  opens,
  createSshLaunchPort,
  createLaunchFailureReporter,
  sessionRuntime
}: StartMainProcessOptions): void => {
  registerWindowBootstrap(windowBootstrapPorts(ownsDocument, permissions));
  const backpressureDiagnostics = createBackpressureDiagnostics();
  configureSettingsRuntime(fileSystem);

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  app.on('ready', () =>
    installDevExtensions(isDev)
      .then(() =>
        startReadyApplication(markerSink, backpressureDiagnostics, {
          permissions,
          opens,
          createSshLaunchPort,
          createLaunchFailureReporter,
          sessionRuntime
        })
      )
      .catch((error) => {
        console.error('Error while loading devtools extensions', error);
      })
  );
};
