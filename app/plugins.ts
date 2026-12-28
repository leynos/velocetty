/** @file Manages plugin lifecycle and exposes plugin APIs to the app. */
import {exec, execFile} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {promisify} from 'node:util';

import {app, dialog, ipcMain as _ipcMain} from 'electron';
import type {BrowserWindow, App, MenuItemConstructorOptions} from 'electron';
import React from 'react';

import Config from 'electron-store';
import ms from 'ms';
import ReactDom from 'react-dom';

import type {IpcMainWithCommands} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';

import * as config from './config';
import {createPluginSettingsPersistence} from './runtime/plugin-settings-persistence';
import {isFunction, isObject} from './utils/runtime-guards';
import {plugs} from './config/paths';
import notify from './notify';
import {createRemoteCssBinding} from './plugin-css-composition';
import type {
  CssDecorationSnapshot,
  PluginCssPorts,
  RendererConfigPreparation,
  RuntimeCssDecoration
} from './plugin-css-advice';
import {createPluginCssPorts, type PluginCssPortDependencies} from './plugin-css-ports';
import {createPluginLoader} from './plugins-load';
import {availableExtensions} from './plugins/extensions';
import {install} from './plugins/install';
import {
  ensureRuntimePluginSettingsPersisted,
  getRuntimePluginCommandDefinitions,
  getRuntimePluginKeybindings,
  mergeRuntimePluginKeybindings
} from './runtime/plugin-runtime';
import mapKeys from './utils/map-keys';

// local storage
const cache = new Config();
const pluginRequire = createRequire(path.resolve(app.getAppPath(), 'plugins.js'));

type ModuleLoader = (request: string, parent?: NodeJS.Module | null, isMain?: boolean) => ReturnType<NodeJS.Require>;
type ModuleWithLoader = typeof import('node:module') & {_load: ModuleLoader};

/**
 * Keymap shape passed through the plugin decoration hooks.
 *
 * Each command maps to one shortcut or a list of them, matching the accepted
 * `keymaps` config shape. `getDecoratedKeymaps` then normalizes every entry to
 * a list via `mapKeys`.
 */
type KeymapConfig = Record<string, string | string[]>;

// The app process only ever invokes the main-process half of the plugin API,
// so it declares that half here rather than borrowing `hyperPlugin`. That type
// lives in `typings/hyper.d.ts` alongside the renderer contract and imports
// renderer modules; reaching for it from this file pulls the whole renderer
// tree into the main-process build program, which `app/tsconfig.build.json`
// does not list, so every such import fails to resolve.
type AppPluginModule = {
  _name?: string;
  _version?: string;
  decorateConfig?: (config: configOptions) => configOptions;
  decorateMenu?: (menu: MenuItemConstructorOptions[]) => MenuItemConstructorOptions[];
  decorateEnv?: (env: Record<string, string>) => Record<string, string>;
  decorateKeymaps?: (keymaps: KeymapConfig) => KeymapConfig;
  extendKeymaps?: KeymapConfig;
  onApp?: (app: App) => void;
  onUnload?: (app: App) => void;
  onWindow?: (window: BrowserWindow) => void;
  onWindowClass?: (windowClass: typeof import('electron').BrowserWindow) => void;
  decorateWindowClass?: (
    windowClass: typeof import('electron').BrowserWindow
  ) => typeof import('electron').BrowserWindow;
};

const pluginPath = plugs.base;
const localPath = plugs.local;

patchModuleLoad();

export type {PluginRuntimeOptions} from './runtime/plugin-settings-persistence';

/** The write-once persistence step, over the real writer and console. */
const pluginSettingsPersistence = createPluginSettingsPersistence({
  persist: (options) => ensureRuntimePluginSettingsPersisted(options),
  warn: (message, details) => {
    if (details === undefined) {
      console.warn(message);
    } else {
      console.warn(message, details);
    }
  }
});

/**
 * Supplies the ports the plugin runtime persists through.
 *
 * `app/start.ts` is the only production caller, and it configures this module
 * before the first window asks for a decorated config. Until then, plugin
 * settings are not persisted; a later call retries once the ports arrive.
 *
 * @param options - The config path, the file port, and the writer runtime.
 */
export const configurePluginRuntime = pluginSettingsPersistence.configure;

/**
 * Persists the runtime plugin defaults once the root has supplied the ports.
 *
 * `app/start.ts` calls this at start-up; the query getters never write.
 */
export const ensureRuntimeDefaultsPersisted = pluginSettingsPersistence.ensurePersisted;

/**
 * Loads one configured plugin list, keeping the modules that expose an API.
 *
 * Declared above the module-level `requirePlugins()` call below: that call runs
 * while this module is still being evaluated, and a `const` declared after it
 * would be in its temporal dead zone. The whole start-up path fails with a
 * `ReferenceError` when that happens, which no mocked unit test can see.
 */
const loadPlugins = createPluginLoader<AppPluginModule>({
  availableExtensions,
  log: (message) => console.log(message),
  notify: (title, body, details) => notify(title, body, details),
  // The plugin directory is the resolution root, so a plugin's own dependency
  // tree is resolved from where it was installed rather than the app's.
  // SAFETY: `pluginRequire` is Node's `require`, which types its result as
  // `any`; the loader only writes the two bookkeeping fields it owns.
  requireModule: <Module>(request: string) => pluginRequire(request) as Module,
  warn: (message) => console.warn(message)
});

// caches
let plugins = config.getPlugins();
let paths = getPaths();
let id = getId(plugins);
let modules = requirePlugins();

function getId(plugins_: any) {
  return JSON.stringify(plugins_);
}

const watchers: Function[] = [];

// we listen on configuration updates to trigger
// plugin installation
config.subscribe(() => {
  const plugins_ = config.getPlugins();
  if (plugins !== plugins_) {
    const id_ = getId(plugins_);
    if (id !== id_) {
      id = id_;
      plugins = plugins_;
      updatePlugins();
    }
  }
});

// patching Module._load
// so plugins can `require` them without needing their own version
// https://github.com/vercel/hyper/issues/619
function patchModuleLoad() {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  // SAFETY: Node exposes the internal loader on `node:module`; this wrapper preserves its call signature.
  const Module = pluginRequire('node:module') as ModuleWithLoader;
  const originalLoad = Module._load;
  /**
   * Serves the Hyper module specifiers a plugin may still require.
   *
   * The deprecated specifiers resolve to this app's own React and to `Object`,
   * which keeps an old plugin loadable without giving it a second copy of the
   * renderer's libraries. Everything else reaches the loader unchanged.
   */
  Module._load = function _load(modulePath: string, parent?: NodeJS.Module | null, isMain?: boolean) {
    // PLEASE NOTE: Code changes here, also need to be changed in
    // lib/utils/plugins.js
    switch (modulePath) {
      case 'react': {
        // DEPRECATED
        return React;
      }
      case 'react-dom': {
        // DEPRECATED
        return ReactDom;
      }
      case 'hyper/component': {
        // DEPRECATED
        return React.PureComponent;
      }
      // These return Object, since they work differently on the backend, than on the frontend.
      // Still needs to be here, to prevent errors, while loading plugins.
      case 'hyper/Notification':
      case 'hyper/notify':
      case 'hyper/decorate': {
        return Object;
      }
      default: {
        return originalLoad.call(this, modulePath, parent, isMain);
      }
    }
  };
}

function checkDeprecatedExtendKeymaps() {
  modules.forEach((plugin) => {
    if (plugin.extendKeymaps) {
      notify('Plugin warning!', `"${plugin._name}" use deprecated "extendKeymaps" handler`);
      return;
    }
  });
}

let updating = false;

/**
 * Installs the plugins the user's configuration lists.
 *
 * One update runs at a time: a request that arrives while another is in flight
 * only reports that, rather than starting a competing install.
 */
function updatePlugins({force = false} = {}) {
  if (updating) {
    return notify('Plugin update in progress');
  }
  updating = true;
  syncPackageJSON();
  const id_ = id;
  install((err) => {
    updating = false;

    if (err) {
      notify('Error updating plugins.', err, {category: 'thrown', error: err, operation: 'plugin-load'});
    } else {
      // flag successful plugin update
      cache.set('hyper.plugins', id_);

      // cache paths
      paths = getPaths();

      // clear require cache
      clearCache();

      // cache modules
      modules = requirePlugins();

      const loaded = modules.length;
      const total = paths.plugins.length + paths.localPlugins.length;
      const pluginVersions = JSON.stringify(getPluginVersions());
      const changed = cache.get('hyper.plugin-versions') !== pluginVersions && loaded === total;
      cache.set('hyper.plugin-versions', pluginVersions);

      // notify watchers
      watchers.forEach((fn) => {
        fn(err, {force});
      });

      if (force || changed) {
        if (changed) {
          notify('Plugins Updated', 'Restart the app or hot-reload with "View" > "Reload" to enjoy the updates!');
        } else {
          notify('Plugins Updated', 'No changes!');
        }
        checkDeprecatedExtendKeymaps();
      }
    }
  });
}

function getPluginVersions() {
  const paths_ = [...paths.plugins, ...paths.localPlugins];
  return paths_.map((path_) => {
    let version: string | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      version = pluginRequire(path.resolve(path_, 'package.json')).version;
      //eslint-disable-next-line no-empty
    } catch {}
    return [path.basename(path_), version];
  });
}

/**
 * Unloads every loaded plugin before its modules are re-read.
 *
 * The unload hooks run first so a plugin releases what it registered while its
 * code is still in memory, then the require cache entries under the plugin
 * directories are dropped so the next load reads the new files.
 */
function clearCache() {
  // trigger unload hooks
  modules.forEach((mod) => {
    if (mod.onUnload) {
      mod.onUnload(app);
    }
  });

  // clear require cache
  for (const entry in pluginRequire.cache) {
    if (entry.indexOf(pluginPath) === 0 || entry.indexOf(localPath) === 0) {
      delete pluginRequire.cache[entry];
    }
  }
}

export {updatePlugins};

export const getLoadedPluginVersions = () => {
  return modules.map((mod) => ({name: mod._name, version: mod._version}));
};

// we schedule the initial plugins update
// a bit after the user launches the terminal
// to prevent slowness
if (cache.get('hyper.plugins') !== id || process.env.HYPER_FORCE_UPDATE) {
  // install immediately if the user changed plugins
  console.log('plugins have changed / not init, scheduling plugins installation');
  setTimeout(() => {
    updatePlugins();
  }, 1000);
}

(() => {
  const baseConfig = config.getConfig();
  if (baseConfig.autoUpdatePlugins) {
    // otherwise update plugins every 5 hours
    setInterval(updatePlugins, ms(baseConfig.autoUpdatePlugins === true ? '5h' : baseConfig.autoUpdatePlugins));
  }
})();

/**
 * Writes the dependency manifest the plugin installer reads.
 *
 * The manifest is generated from the active configuration's plugin lists, so
 * the installer sees exactly the plugins the app is configured to load.
 */
function syncPackageJSON() {
  const dependencies = toDependencies(plugins);
  const pkg = {
    name: 'hyper-plugins',
    description: 'Auto-generated from `config.json5`!',
    private: true,
    version: '0.0.1',
    repository: 'vercel/hyper',
    license: 'MIT',
    homepage: 'https://hyper.is',
    dependencies
  };

  const file = path.resolve(pluginPath, 'package.json');
  try {
    writeFileSync(file, JSON.stringify(pkg, null, 2));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    alert(`An error occurred writing to ${file}: ${reason}`);
  }
}

function alert(message: string) {
  void dialog.showMessageBox({
    message,
    buttons: ['Ok']
  });
}

function toDependencies(plugins_: {plugins: string[]}) {
  const obj: Record<string, string> = {};
  plugins_.plugins.forEach((plugin) => {
    const regex = /.(@|#)/;
    const match = regex.exec(plugin);

    if (match) {
      const index = match.index + 1;
      const pieces: string[] = [];

      pieces[0] = plugin.slice(0, index);
      pieces[1] = plugin.slice(index + 1);
      obj[pieces[0]] = pieces[1];
    } else {
      obj[plugin] = 'latest';
    }
  });
  return obj;
}

export const subscribe = (fn: Function) => {
  watchers.push(fn);
  return () => {
    watchers.splice(watchers.indexOf(fn), 1);
  };
};

function getPaths() {
  return {
    plugins: plugins.plugins.map((name) => {
      return path.resolve(pluginPath, 'node_modules', name.split('#')[0]);
    }),
    localPlugins: plugins.localPlugins.map((name) => {
      return path.resolve(localPath, name);
    })
  };
}

// expose to renderer
export {getPaths};

/**
 * Reports the plugin directories the renderer needs to resolve modules.
 *
 * @returns The installed-plugin directory and the local-plugin directory.
 */
export const getBasePaths = () => {
  return {path: pluginPath, localPath};
};

/**
 * Loads every configured plugin module, skipping the ones that fail.
 *
 * @returns The loaded modules, in configuration order.
 */
function requirePlugins(): any[] {
  const {plugins: plugins_, localPlugins} = paths;
  return loadPlugins([...plugins_, ...localPlugins]);
}

export const onApp = (app_: App) => {
  modules.forEach((plugin) => {
    if (plugin.onApp) {
      try {
        plugin.onApp(app_);
      } catch (error) {
        notify('Plugin error!', `"${plugin._name}" has encountered an error. Check Developer Tools for details.`, {
          category: 'thrown',
          error,
          operation: 'plugin-hook'
        });
      }
    }
  });
};

export const onWindowClass = (win: BrowserWindow) => {
  modules.forEach((plugin) => {
    if (plugin.onWindowClass) {
      try {
        plugin.onWindowClass(win);
      } catch (error) {
        notify('Plugin error!', `"${plugin._name}" has encountered an error. Check Developer Tools for details.`, {
          category: 'thrown',
          error,
          operation: 'plugin-hook'
        });
      }
    }
  });
};

export const onWindow = (win: BrowserWindow) => {
  modules.forEach((plugin) => {
    if (plugin.onWindow) {
      try {
        plugin.onWindow(win);
      } catch (error) {
        notify('Plugin error!', `"${plugin._name}" has encountered an error. Check Developer Tools for details.`, {
          category: 'thrown',
          error,
          operation: 'plugin-hook'
        });
      }
    }
  });
};

function acceptsDecoration(result: unknown, type: 'object' | 'function') {
  return Boolean(result) && (type === 'object' ? isObject(result) : isFunction(result));
}

type ConfigDecorationObserver = (name: string, before: CssDecorationSnapshot, after: CssDecorationSnapshot) => void;

function cssDecorationSnapshot(config_: configOptions): CssDecorationSnapshot {
  return {css: config_.css, termCSS: config_.termCSS};
}

function captureBeforeDecoration(
  observer: ConfigDecorationObserver | undefined,
  name: string | undefined,
  config_: configOptions
) {
  if (!observer || !name) return;
  const before = cssDecorationSnapshot(config_);
  return (after: configOptions) => observer(name, before, cssDecorationSnapshot(after));
}

function decorateEntity(
  base: any,
  key: string,
  type: 'object' | 'function',
  observeConfigDecoration?: ConfigDecorationObserver
) {
  let decorated = base;
  modules.forEach((plugin) => {
    if (plugin[key]) {
      let res: unknown;
      const capture = captureBeforeDecoration(observeConfigDecoration, plugin._name, decorated);
      try {
        res = plugin[key](decorated);
      } catch (error) {
        notify('Plugin error!', `"${plugin._name}" when decorating ${key}`, {
          category: 'thrown',
          error,
          operation: 'plugin-decoration'
        });
        return;
      }
      if (acceptsDecoration(res, type)) {
        decorated = res;
        capture?.(decorated);
      } else {
        // The user-facing text names the plugin and hook; the log records only
        // the bounded category, because a plugin's name may be user data.
        notify('Plugin error!', `"${plugin._name}": invalid return type for \`${key}\``, {
          category: 'invalid-return',
          operation: 'plugin-decoration'
        });
      }
    }
  });

  return decorated;
}

function decorateObject<T>(base: T, key: string, observeConfigDecoration?: ConfigDecorationObserver): T {
  return decorateEntity(base, key, 'object', observeConfigDecoration);
}

function decorateClass(base: any, key: string) {
  return decorateEntity(base, key, 'function');
}

/** Example: pluginCssPorts(notify) supplies raw merged profiles and the latest module list. */
export function pluginCssPorts(notifyUser: PluginCssPortDependencies['notify']): PluginCssPorts {
  const ports = createPluginCssPorts({
    config,
    getModules: () => modules,
    notify: notifyUser,
    onPluginChange: subscribe
  });
  return {
    ...ports,
    getProfileNames: () => [...new Set([config.getDefaultProfile(), ...config.getProfiles().map(({name}) => name)])]
  };
}

/**
 * Electron remote requires this module by path, so its query must be a stable named export.
 * Example: startup binds the IPC reader once before any renderer loads the module.
 */
export const {bind: bindPluginCssReader, read: getDeprecatedConfig} = createRemoteCssBinding();

let rendererConfigObserver: ((preparation: RendererConfigPreparation) => void) | undefined;

/** Example: the composition root binds the CSS observer before renderer delivery starts. */
export function bindRendererConfigObserver(observer: (preparation: RendererConfigPreparation) => void) {
  if (rendererConfigObserver) throw new Error('Renderer config observer already bound');
  rendererConfigObserver = observer;
}

export const decorateMenu = (tpl: MenuItemConstructorOptions[]) => {
  return decorateObject(tpl, 'decorateMenu');
};

export const getDecoratedEnv = (baseEnv: NodeJS.ProcessEnv) => {
  return decorateObject(baseEnv, 'decorateEnv');
};

/**
 * Returns the effective configuration for one profile.
 *
 * The profile's merged configuration is decorated by every plugin, completed
 * with the palette the import applied, and translated from the legacy hterm
 * CSS selectors. Decoration reads no bundled file, so opening a window cannot
 * be affected by a later read fault.
 *
 * @param profile - The profile name to resolve.
 * @returns The decorated and translated configuration.
 *
 * @example
 * ```ts
 * getDecoratedConfig('default').colors.black; // the effective black
 * ```
 */
export const getDecoratedConfig = (profile: string) => {
  // The composition helper copies the imported palette before decoration, so
  // in-place plugin edits cannot remove the colours decoration falls back to.
  const fixedConfig = config.decorateProfileConfig(profile, (baseConfig) =>
    decorateObject(baseConfig, 'decorateConfig')
  );
  return config.htermConfigTranslate(fixedConfig);
};

/** Example: prepareRendererConfig('default') reports only the CSS actually delivered to a renderer. */
export const prepareRendererConfig = (profile: string) => {
  if (!rendererConfigObserver) throw new Error('Renderer config observer is not bound');
  const decorations: RuntimeCssDecoration[] = [];
  let base: CssDecorationSnapshot | undefined;
  const fixedConfig = config.decorateProfileConfig(profile, (baseConfig) => {
    base = cssDecorationSnapshot(baseConfig);
    return decorateObject(baseConfig, 'decorateConfig', (name, before, after) => {
      decorations.push({name, before, after});
    });
  });
  const prepared = config.htermConfigTranslate(fixedConfig);
  if (!base) throw new Error('Renderer config preparation did not capture its profile');
  rendererConfigObserver({profile, base, decorations});
  return prepared;
};

export const getDecoratedKeymaps = () => {
  const baseKeymaps = config.getKeymaps();
  const runtimeKeymaps = getRuntimePluginKeybindings(config.getConfig());
  const keymapsWithRuntimeContributions = mergeRuntimePluginKeybindings(baseKeymaps, runtimeKeymaps);
  // Ensure that all keys are in an array and don't use deprecated key combination`
  const decoratedKeymaps = mapKeys(decorateObject(keymapsWithRuntimeContributions, 'decorateKeymaps'));
  return decoratedKeymaps;
};

export const getRuntimePluginCommands = () => {
  return getRuntimePluginCommandDefinitions(config.getConfig());
};

export const getDecoratedBrowserOptions = <T>(defaults: T): T => {
  return decorateObject(defaults, 'decorateBrowserOptions');
};

export const decorateWindowClass = <T>(defaults: T): T => {
  return decorateObject(defaults, 'decorateWindowClass');
};

export const decorateSessionOptions = <T>(defaults: T): T => {
  return decorateObject(defaults, 'decorateSessionOptions');
};

export const decorateSessionClass = <T>(Session: T): T => {
  return decorateClass(Session, 'decorateSessionClass');
};

export {toDependencies as _toDependencies};

// SAFETY: Electron's ipcMain implements the native handle API; this type adds the repository's command map.
const ipcMain = _ipcMain as IpcMainWithCommands;

ipcMain.handle('child_process.exec', (_event, command, options) => {
  return promisify(exec)(command, options);
});

ipcMain.handle('child_process.execFile', (_event, file, args, options) => {
  return promisify(execFile)(file, args, options);
});

ipcMain.handle('getLoadedPluginVersions', () => getLoadedPluginVersions());
ipcMain.handle('getPaths', () => getPaths());
ipcMain.handle('getBasePaths', () => getBasePaths());
ipcMain.handle('getDecoratedConfig', (_e, profile) => getDecoratedConfig(profile));
ipcMain.handle('getDecoratedKeymaps', () => getDecoratedKeymaps());
ipcMain.handle('getRuntimePluginCommands', () => getRuntimePluginCommands());
