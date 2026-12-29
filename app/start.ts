/** @file Starts the Electron main process after command-line diagnostics. */
import {createRequire} from 'node:module';
import path from 'node:path';

import {initialize as remoteInitialize} from '@electron/remote/main';
import {app, BrowserWindow, ipcMain, Menu, screen, session} from 'electron';
import isDev from 'electron-is-dev';
import {gitDescribe} from 'git-describe';
import parseUrl from 'parse-url';
import {isString} from './utils/runtime-guards';
import type {VelocettyRuntimeGlobals} from '../typings/runtime-globals';

import {createCommandTable, createReloadableDispatcher} from './commands';
import * as config from './config';
import type {E2EMarkerSink} from './config/e2e-marker-sink';
import * as AppMenu from './menus/menu';
import * as plugins from './plugins';
import {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {
  registerPluginCssReader,
  createPluginCssReaders,
  createRendererConfigCommand,
  windowCssCommands
} from './plugin-css-composition';
import {initializePluginCssBeforeFirstWindow, inspectingWindowFactory} from './plugin-css-lifecycle';
import notify from './notify';
import {getGoldenPathNotificationMessage} from './runtime/golden-path-message';
import {newWindow} from './ui/window';
import {BackpressureDiagnostics} from './runtime/output-diagnostics';
import {installCLI} from './utils/cli-install';
import {configureSshProtocolClient} from './utils/ssh-protocol-client';
import {configureGpuMode} from './utils/configure-gpu';
import * as systemContextMenu from './utils/system-context-menu';
import * as windowUtils from './utils/window-utils';

remoteInitialize();

// Configuration is already initialized by the entry point, `index.mts`, which
// runs `config.setup()` before importing this module. It cannot be done here:
// the import above of `./plugins` evaluates that module's body, and its body
// reads the plugin lists from the configuration. `remoteInitialize()` stays
// ahead of it because it registers the remote module before any window loads.

import {randomUUID} from 'node:crypto';

import {registerClipboardIpcHandlers} from './clipboard';
import {cfgPath} from './config/paths';
import {configWriteState} from './config/config-write-state';
import {requestSettingsSurface} from './settings/open-request';
import {registerSettingsIpcHandlers} from './settings/settings-ipc';
import {createConfiguredSettingsService} from './settings/settings-composition';

import type {ConfigWriterRuntime} from './config/config-writer-composition';
import type {ConfigFileSystemPort} from './config/config-file-writer';

const windowSet = new Set<BrowserWindow>();
type VelocettyRuntimeGlobal = typeof globalThis & VelocettyRuntimeGlobals;

// Expose app root so renderer remote module lookups can resolve app-side
// modules without depending on renderer bundle location.
// SAFETY: This global is extended by `VelocettyRuntimeGlobals` for the Electron main process.
(globalThis as VelocettyRuntimeGlobal).__velocettyAppRoot = app.getAppPath();

// Register before any window loads so renderers can paste from first paint.
registerClipboardIpcHandlers();
const {
  advice: pluginCssAdvice,
  read: readPluginCss,
  reportRuntimeDecorations
} = createPluginCssReaders({
  reporter: createCustomCssAdvisoryReporter(),
  now: () => performance.now(),
  record: (record) => console.debug('[plugin-css] inspection', record)
});
plugins.bindPluginCssReader(readPluginCss);
const inspectPluginCss = () => pluginCssAdvice.inspect(plugins.pluginCssPorts(notify));
const delivery = createRendererConfigCommand(plugins.prepareRendererConfig, (details) => {
  console.warn('[plugin-css]', details);
});
delivery.bindRendererConfigObserver((preparation) => {
  reportRuntimeDecorations(plugins.pluginCssPorts(notify), preparation, (record) => {
    console.debug('[plugin-css] delivery', record);
  });
});
registerPluginCssReader(ipcMain, readPluginCss);

/** The one log adapter for the settings service, so every bounded line reaches the same sink. */
const logSettingsLine = (message: string): void => console.error(message);

// expose to plugins
app.config = config;
app.plugins = {
  ...plugins,
  ...windowCssCommands(plugins, inspectPluginCss, readPluginCss),
  deliverRendererConfig: delivery.deliverRendererConfig
};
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

const url = `file://${path.resolve(app.getAppPath(), 'index.html')}`;
console.log('electron will open', url);

async function installDevExtensions(isDev_: boolean) {
  if (!isDev_) {
    return [];
  }
  const {REACT_DEVELOPER_TOOLS, REDUX_DEVTOOLS} = await import('electron-devtools-installer');
  // electron-devtools-installer 3.x does not re-export this helper from its
  // public API, so it is reached through the package's `dist` subpath. That
  // package is CommonJS and its `.d.ts` describes the shape `require()` returns,
  // but `module: NodeNext` preserves a real dynamic `import()` in the emitted
  // CommonJS, which Node routes through the ESM loader and so nests the callable
  // one level deeper under `default.default`. Loading it with `createRequire`,
  // as this app does for its other CommonJS-only dependencies, keeps the
  // declared and actual shapes in agreement.
  const downloadChromeExtension: typeof import('electron-devtools-installer/dist/downloadChromeExtension.js')['default'] =
    createRequire(path.resolve(app.getAppPath(), 'start.js'))(
      'electron-devtools-installer/dist/downloadChromeExtension.js'
    ).default;

  const extensions = [REACT_DEVELOPER_TOOLS, REDUX_DEVTOOLS];
  const forceDownload = Boolean(process.env.UPGRADE_EXTENSIONS);

  const results = await Promise.allSettled(
    extensions.map(async (extensionReference) => {
      const extensionId = isString(extensionReference) ? extensionReference : extensionReference.id;
      const extensionFolder = await downloadChromeExtension(extensionId, forceDownload);
      const installedExtension = session.defaultSession.extensions.getExtension(extensionId);
      if (installedExtension) {
        session.defaultSession.extensions.removeExtension(extensionId);
      }
      const loadedExtension = await session.defaultSession.extensions.loadExtension(extensionFolder, {
        allowFileAccess: true
      });
      return loadedExtension.name;
    })
  );

  for (const result of results) {
    if (result.status === 'rejected') {
      // DevTools installs can fail on Linux arm64; don't block the app from opening.
      console.warn('DevTools extension install failed:', result.reason);
    }
  }

  return results;
}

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
    })
  );
}

function initializeWindows(createWindow: NonNullable<typeof app.createWindow>, makeMenu: () => void) {
  initializePluginCssBeforeFirstWindow({
    bindInspectingWindowFactory: () => {
      app.createWindow = inspectingWindowFactory(inspectPluginCss, createWindow);
    },
    bindWindowFactory: () => {
      app.createWindow = createWindow;
    },
    registerWindowLifecycle: () => registerWindowLifecycle(createWindow),
    onApp: () => plugins.onApp(app),
    makeMenu,
    subscribeToPluginChanges: () => plugins.subscribe(plugins.onApp.bind(undefined, app)),
    startCssInspection: () => pluginCssAdvice.start(plugins.pluginCssPorts(notify)),
    subscribeToConfigChanges: () => config.subscribe(makeMenu),
    createInitialWindow: () => {
      createWindow();
    }
  });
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
 * @param options - The sink this process reports through.
 *
 * @example
 * ```ts
 * startMainProcess({markerSink: silentMarkerSink}); // an ordinary launch
 * ```
 */
export const startMainProcess = ({markerSink, fileSystem}: StartMainProcessOptions): void => {
  const backpressureDiagnostics = createBackpressureDiagnostics();
  configureSettingsRuntime(fileSystem);

  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  app.on('ready', () =>
    installDevExtensions(isDev)
      .then(() => {
        function createWindow(
          fn?: (win: BrowserWindow) => void,
          options: {size?: [number, number]; position?: [number, number]} = {},
          profileName: string = config.getDefaultProfile()
        ) {
          const cfg = plugins.getDecoratedConfig(profileName);

          const winSet = config.getWin();
          let [startX, startY] = winSet.position;

          const [width, height] = options.size ?? cfg.windowSize ?? winSet.size;

          const winPos = options.position;

          // Open the new window roughly the height of the header away from the
          // previous window. This also ensures in multi monitor setups that the
          // new terminal is on the correct screen.
          const focusedWindow = BrowserWindow.getFocusedWindow() || app.getLastFocusedWindow();
          // In case of options defaults position and size, we should ignore the focusedWindow.
          if (winPos !== undefined) {
            [startX, startY] = winPos;
          } else if (focusedWindow) {
            const points = focusedWindow.getPosition();
            const currentScreen = screen.getDisplayNearestPoint({
              x: points[0],
              y: points[1]
            });

            const biggestX = points[0] + 100 + width - currentScreen.bounds.x;
            const biggestY = points[1] + 100 + height - currentScreen.bounds.y;

            startX = biggestX > currentScreen.size.width ? 50 : points[0] + 34;
            startY = biggestY > currentScreen.size.height ? 50 : points[1] + 34;
          }

          if (!windowUtils.positionIsValid([startX, startY])) {
            [startX, startY] = config.windowDefaults.windowPosition;
          }

          const hwin = newWindow(
            {width, height, x: startX, y: startY},
            cfg,
            execCommand,
            markerSink,
            {
              diagnostics: backpressureDiagnostics
            },
            fn,
            profileName
          );
          windowSet.add(hwin);
          void hwin.loadURL(url);

          // the window can be closed by the browser process itself
          hwin.on('close', () => {
            hwin.clean();
            windowSet.delete(hwin);
          });

          return hwin;
        }

        // Every command's side effect is wired here, at the composition root: the
        // table itself imports no Electron module, no configuration query, and no
        // plugin runtime. The marker sink comes from the module `setup` handed
        // the entry point's sink to, so the commands the lane's presses execute
        // are reported only while the lane runs.
        //
        // The profiles are read on every build rather than once, because
        // `makeMenu` rebuilds this table below: the menu is built from the
        // current profiles, so a profile the user adds during a session must
        // reach the table its menu entry dispatches into. `execCommand` keeps one
        // identity across those rebuilds, so a window opened earlier still
        // reaches the current table.
        const buildCommandTable = () =>
          createCommandTable({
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
            openWindow: (profileName) => {
              createWindow(undefined, undefined, profileName);
            },
            popupApplicationMenu: () => {
              Menu.getApplicationMenu()?.popup({x: 25, y: 22});
            },
            profileNames: config.getConfig().profiles.map((profile) => profile.name),
            removeSystemContextMenu: systemContextMenu.remove,
            updatePlugins: plugins.updatePlugins
          });

        const commands = createReloadableDispatcher(buildCommandTable());
        const execCommand = commands.dispatch;

        const makeMenu = () => {
          // Rebuild the table first: the menu below is built from the current
          // profiles, so each `window:new:<profile>` entry it adds must already
          // resolve to a handler.
          commands.refresh(buildCommandTable());
          const menu = plugins.decorateMenu(AppMenu.createMenu(plugins.getLoadedPluginVersions, execCommand));

          installDockMenu(createWindow);

          Menu.setApplicationMenu(AppMenu.buildMenu(menu));
        };

        initializeWindows(createWindow, makeMenu);
        configureProtocolClient();
      })
      .catch((error) => {
        console.error('Error while loading devtools extensions', error);
      })
  );
};

/**
 * Get last focused BrowserWindow or create new if none and callback
 * @param callback Function to call with the BrowserWindow
 */
function GetWindow(callback: (win: BrowserWindow) => void) {
  const lastWindow = app.getLastFocusedWindow();
  if (lastWindow) {
    callback(lastWindow);
  } else if (Object.hasOwn(app, 'createWindow')) {
    app.createWindow(callback);
  } else {
    // If createWindow doesn't exist yet ('ready' event was not fired),
    // sets his callback to an app.windowCallback property.
    app.windowCallback = callback;
  }
}

app.on('open-file', (_event, path) => {
  GetWindow((win: BrowserWindow) => {
    win.rpc.emit('open file', {path});
  });
});

app.on('open-url', (_event, sshUrl) => {
  GetWindow((win: BrowserWindow) => {
    win.rpc.emit('open ssh', parseUrl(sshUrl));
  });
});
