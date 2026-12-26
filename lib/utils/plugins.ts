/**
 * @file Renderer plugin loading and React/Redux decoration utilities.
 *
 * Responsibilities:
 * - Load renderer plugins and wire them into the Redux/React pipeline.
 * - Provide connector helpers for plugin-authored UI components.
 *
 * Usage:
 * - Imported by renderer entry points to register plugin hooks.
 */
// eslint-disable-next-line eslint-comments/disable-enable-pair
/* eslint-disable @typescript-eslint/no-unsafe-return */
import ChildProcess from 'node:child_process';
import nodeModule, {createRequire} from 'node:module';
import pathModule from 'node:path';

import React, {PureComponent} from 'react';
import type {ComponentType} from 'react';

// TODO: Should be updates to new async API https://medium.com/@nornagon/electrons-remote-module-considered-harmful-70d69500f31
import ReactDOM from 'react-dom';
import {connect as reduxConnect} from 'react-redux';
import type {Dispatch, Middleware} from 'redux';

import type {
  RuntimePluginManifest,
  RuntimeTabDecorationProvider,
  RuntimeTabDecoration as RuntimePluginTabDecoration
} from '@shared/runtime/golden-path-demo';
import {isFunction, isNumber, isObject, isString} from '@shared/types/guards';
import {runtimePluginManifests} from '@shared/runtime/golden-path-demo';
import type {
  hyperPlugin,
  IUiReducer,
  ISessionReducer,
  ITermGroupReducer,
  HyperState,
  HyperDispatch,
  TabProps,
  TabsProps,
  TermGroupOwnProps,
  TermProps,
  Assignable,
  HyperActions
} from '../../typings/hyper';
import Notification from '../components/notification';

import IPCChildProcess from './ipc-child-process';
import {getConfig as getRendererConfig, subscribe as subscribeRendererConfig} from './config';
import notify from './notify';
import {ObjectTypedKeys} from './object';
import {loadRemotePluginsModule, type RemotePluginsModule} from './remote-plugins';
import {
  asTabDecorationProviderId,
  asTabId,
  registerTabDecorationProvider,
  resolveTabDecoration,
  subscribeTabDecorationProviderChanges,
  tabDecorationProviders,
  type TabDecoration,
  type TabDecorationBadge,
  type TabDecorationContext,
  type TabDecorationProviderId,
  type TabDecorationProvider,
  type TabDecorationWidget
} from './tab-decoration-providers';

type ConnectOptions = NonNullable<Parameters<typeof reduxConnect>[3]>;
type LoadedPluginVersion = ReturnType<RemotePluginsModule['getLoadedPluginVersions']>[number];
type PluginConnector = {state: PluginHook[]; dispatch: PluginHook[]};
type PluginConnectorRegistry = Record<'Terms' | 'Header' | 'Hyper' | 'Notifications' | 'Settings', PluginConnector>;
type PluginPropsDecoratorRegistry = {
  getTermProps: PluginHook[];
  getTabProps: PluginHook[];
  getTabsProps: PluginHook[];
  getTermGroupProps: PluginHook[];
};
type PluginReducerDecoratorRegistry = {
  reduceUI: IUiReducer[];
  reduceSessions: ISessionReducer[];
  reduceTermGroups: ITermGroupReducer[];
};
type PluginHookResult = object | string | number | boolean | bigint | symbol | null | undefined;
type DecorateReducer = {
  (name: 'reduceUI', fn: IUiReducer): IUiReducer;
  (name: 'reduceSessions', fn: ISessionReducer): ISessionReducer;
  (name: 'reduceTermGroups', fn: ITermGroupReducer): ITermGroupReducer;
};
type PluginHook = ((...args: unknown[]) => PluginHookResult) & {
  _pluginName?: string;
  _pluginVersion?: string | null;
};
// The cache holds component classes with incompatible props signatures.
// biome-ignore lint/suspicious/noExplicitAny: heterogeneous plugin-decorated React component props require an erased cache type
type ErasedComponentProps = any;
// The reducer registry joins three state types under plugin-defined hooks.
// biome-ignore lint/suspicious/noExplicitAny: the Hyper plugin reducer boundary erases distinct Redux state shapes
type ErasedReducerValue = any;

// remote interface to `../plugins`
let remotePlugins: RemotePluginsModule | undefined;
const getRemotePlugins = (): RemotePluginsModule => {
  remotePlugins ??= loadRemotePluginsModule();
  return remotePlugins;
};

// `require`d modules
let modules: hyperPlugin[] = [];

// cache of decorated components
let decorated: Partial<Record<string, React.ComponentClass<ErasedComponentProps>>> = {};

// various caches extracted of the plugin methods
let connectors: PluginConnectorRegistry;
let middlewares: Middleware[];
let uiReducers: IUiReducer[];
let sessionsReducers: ISessionReducer[];
let termGroupsReducers: ITermGroupReducer[];
let tabPropsDecorators: PluginHook[];
let tabsPropsDecorators: PluginHook[];
let termPropsDecorators: PluginHook[];
let termGroupPropsDecorators: PluginHook[];
let propsDecorators: PluginPropsDecoratorRegistry;
let reducersDecorators: PluginReducerDecoratorRegistry;

const buildProviderId = (pluginName: string, providerId: string): TabDecorationProviderId =>
  asTabDecorationProviderId(`${pluginName}.${providerId}`);

const isPluginHook = (value: unknown): value is PluginHook => typeof value === 'function';

const resolveRuntimePluginSettings = (manifest: RuntimePluginManifest) => {
  const config = getRendererConfig();
  const pluginNamespace = config.plugins ?? {};
  const candidate = pluginNamespace[manifest.id];
  return {...manifest.settingsDefaults, ...candidate};
};

const mapRuntimeToTabDecoration = (
  runtimeDecoration: RuntimePluginTabDecoration | null | undefined
): TabDecoration | null | undefined => {
  if (!runtimeDecoration) {
    return undefined;
  }

  const mappedDecoration: TabDecoration = {
    title: runtimeDecoration.title,
    subtitle: runtimeDecoration.subtitle
  };

  if (runtimeDecoration.badges && runtimeDecoration.badges.length > 0) {
    mappedDecoration.badges = runtimeDecoration.badges.map<TabDecorationBadge>((badge) => ({
      text: badge.text,
      icon: badge.icon,
      tooltip: badge.tooltip,
      kind: badge.kind
    }));
  }

  if (runtimeDecoration.widgets && runtimeDecoration.widgets.length > 0) {
    mappedDecoration.widgets = runtimeDecoration.widgets.map<TabDecorationWidget>((widget) => ({
      icon: widget.icon,
      command: widget.command,
      tooltip: widget.tooltip
    }));
  }

  return mappedDecoration;
};

const registerRuntimeProvider = (
  manifest: RuntimePluginManifest,
  provider: RuntimeTabDecorationProvider,
  providerIndex: number
) => {
  const providerId = provider.id.trim().length > 0 ? provider.id.trim() : `provider-${providerIndex + 1}`;
  registerTabDecorationProvider({
    id: buildProviderId(`runtime:${manifest.id}`, providerId),
    priority: provider.priority,
    provideDecoration: (context) => {
      const runtimeSettings = resolveRuntimePluginSettings(manifest);
      if (runtimeSettings.enabled === false) {
        return;
      }

      return mapRuntimeToTabDecoration(provider.provideDecoration(context, runtimeSettings));
    },
    // Emit explicit updates when config reload events occur.
    subscribe: (onDidChange) => subscribeRendererConfig(() => onDidChange())
  });
};

const registerRuntimeTabDecorationProviders = () => {
  runtimePluginManifests.forEach((manifest) => {
    manifest.tabDecorationProviders.forEach((provider, providerIndex) => {
      registerRuntimeProvider(manifest, provider, providerIndex);
    });
  });
};

const isProviderDecoration = (candidate: unknown): candidate is TabDecorationProvider['provideDecoration'] =>
  typeof candidate === 'function';

const isProviderSubscription = (candidate: unknown): candidate is NonNullable<TabDecorationProvider['subscribe']> =>
  typeof candidate === 'function';

/**
 * A plugin-supplied provider that has passed validation.
 *
 * `provideDecoration` is required here rather than left optional as it is on
 * `Partial<TabDecorationProvider>`: the validating guard is what establishes
 * it, and saying so in the type is what keeps the registration site free of a
 * second check or an assertion.
 */
type ValidProviderCandidate = Partial<TabDecorationProvider> & Pick<TabDecorationProvider, 'provideDecoration'>;

const isValidProviderCandidate = (candidate: unknown): candidate is ValidProviderCandidate => {
  if (!isObject(candidate) || !('provideDecoration' in candidate)) {
    return false;
  }
  return isProviderDecoration(candidate.provideDecoration);
};

const normalizeProviderId = (provider: Partial<TabDecorationProvider>, providerIndex: number): string => {
  if (isString(provider.id) && provider.id.trim().length > 0) {
    return provider.id.trim();
  }
  return `provider-${providerIndex + 1}`;
};

const normalizeSubscribe = (
  provider: Partial<TabDecorationProvider>
): TabDecorationProvider['subscribe'] | undefined => {
  if (isProviderSubscription(provider.subscribe)) {
    return provider.subscribe;
  }
  return undefined;
};

const normalizePriority = (provider: Partial<TabDecorationProvider>): number => {
  return isNumber(provider.priority) ? provider.priority : 0;
};

const registerProvidersFromPlugin = (pluginName: string, providerList: unknown) => {
  if (!Array.isArray(providerList)) {
    return;
  }

  providerList.forEach((candidate, providerIndex) => {
    if (!isValidProviderCandidate(candidate)) {
      return;
    }

    registerTabDecorationProvider({
      id: buildProviderId(pluginName, normalizeProviderId(candidate, providerIndex)),
      priority: normalizePriority(candidate),
      provideDecoration: candidate.provideDecoration,
      subscribe: normalizeSubscribe(candidate)
    });
  });
};

type TabLike = {
  uid: string;
  tabIndex: number;
  isActive?: boolean;
  hasActivity?: boolean;
  title?: string;
  tabType?: 'terminal' | 'settings';
};

type ParentPropsLike = Partial<TabsProps>;

const getTabDecorationContext = (tab: TabLike): TabDecorationContext => {
  const context: TabDecorationContext = {
    tabId: asTabId(String(tab.uid)),
    tabIndex: tab.tabIndex,
    active: Boolean(tab.isActive),
    hasActivity: Boolean(tab.hasActivity),
    title: tab.title
  };
  if (tab.tabType !== undefined) {
    context.tabType = tab.tabType;
  }
  return context;
};

// expose decorated component instance to the higher-order components
function exposeDecorated<P extends object>(Component_: React.ComponentType<P>): React.ComponentClass<P, unknown> {
  return class DecoratedComponent extends React.Component<P> {
    onRef = (decorated_: unknown) => {
      // SAFETY: Plugin-decorated props may carry this optional callback; the
      // existence check below precedes invocation.
      const {onDecorated} = this.props as P & {onDecorated?: (instance: unknown) => void};
      if (onDecorated) {
        try {
          onDecorated(decorated_);
        } catch (error) {
          notify('Plugin error', `Error occurred. Check Developer Tools for details`, {error: error});
        }
      }
    };
    render() {
      return React.createElement(Component_, Object.assign({}, this.props, {ref: this.onRef}));
    }
  };
}

function getDecorated<P extends object>(parent: React.ComponentType<P>, name: string): React.ComponentClass<P> {
  if (!decorated[name]) {
    let class_ = exposeDecorated(parent);
    class_.displayName = `_exposeDecorated(${name})`;

    modules.forEach((mod) => {
      const method = `decorate${name}`;
      // SAFETY: The plugin hook contract names a callable decorator; a
      // truthy invalid hook is caught and reported by the invocation below.
      const fn = mod[method as keyof hyperPlugin] as (Function & {_pluginName: string}) | undefined;

      if (fn) {
        let class__;

        try {
          class__ = fn(class_, {React, PureComponent, Notification, notify});
          class__.displayName = `${fn._pluginName}(${name})`;
        } catch (error) {
          notify(
            'Plugin error',
            `${fn._pluginName}: Error occurred in \`${method}\`. Check Developer Tools for details`,
            {error: error}
          );
          return;
        }

        if (!class__ || !isFunction(class__.prototype.render)) {
          notify(
            'Plugin error',
            `${fn._pluginName}: Invalid return value of \`${method}\`. No \`render\` method found. Please return a \`React.Component\`.`
          );
          return;
        }

        class_ = class__;
      }
    });

    decorated[name] = class_;
  }

  return decorated[name];
}

// for each component, we return a higher-order component
// that wraps with the higher-order components
// exposed by plugins
export function decorate<P extends object>(
  Component_: React.ComponentType<P>,
  name: string
): React.ComponentClass<P, {hasError: boolean}> {
  return class DecoratedComponent extends React.Component<P, {hasError: boolean}> {
    constructor(props: P) {
      super(props);
      this.state = {hasError: false};
    }
    componentDidCatch() {
      this.setState({hasError: true});
      // No need to detail this error because React print these information.
      notify(
        'Plugin error',
        `Plugins decorating ${name} has been disabled because of a plugin crash. Check Developer Tools for details.`
      );
    }
    render() {
      const Sub = this.state.hasError ? Component_ : getDecorated(Component_, name);
      return React.createElement(Sub, this.props);
    }
  };
}

// patching Module._load
// so plugins can `require` them without needing their own version
// https://github.com/vercel/hyper/issues/619
type ModuleLoader = (request: string, parent?: NodeJS.Module | null, isMain?: boolean) => ReturnType<NodeJS.Require>;
type ModuleWithLoader = typeof nodeModule & {_load: ModuleLoader};
type RuntimeGlobalScope = Omit<typeof globalThis, 'window'> & {window?: Window};

const isRuntimeRequire = (candidate: unknown): candidate is NodeJS.Require => typeof candidate === 'function';
// SAFETY: Renderer modules are also imported in Node tests, where `window` is absent.
const runtimeGlobal = globalThis as RuntimeGlobalScope;

/**
 * Builds the fallback loader used when no renderer `require` is present.
 *
 * Electron always provides `window.require`, so this path exists for Node
 * tooling (tests, SSGs) that imports renderer modules directly. The base is a
 * pathspec rather than `import.meta.url` because the renderer bundle is an
 * IIFE, where `import.meta` is empty and `createRequire` rejects it: reading it
 * at module scope would throw while the bundle loads, before any plugin runs.
 *
 * @returns A `require` rooted at the process working directory.
 */
const createFallbackRequire = (): NodeJS.Require => createRequire(pathModule.resolve('package.json'));

const moduleRequire = createFallbackRequire();

const getRuntimeRequire = (): NodeJS.Require => {
  const rendererRequire = runtimeGlobal.window?.require;
  return isRuntimeRequire(rendererRequire) ? rendererRequire : moduleRequire;
};

// SAFETY: Node exposes the internal loader on `node:module`; this wrapper preserves its call signature.
const nodeModuleWithLoader = nodeModule as ModuleWithLoader;
const originalLoad = nodeModuleWithLoader._load;
nodeModuleWithLoader._load = function _load(path: string, parent?: NodeJS.Module | null, isMain?: boolean) {
  // PLEASE NOTE: Code changes here, also need to be changed in
  // app/plugins.js
  switch (path) {
    case 'react': {
      console.warn('DEPRECATED: If your plugin requires `react`, it must bundle it as a dependency');
      return React;
    }
    case 'react-dom': {
      console.warn('DEPRECATED: If your plugin requires `react-dom`, it must bundle it as a dependency');
      return ReactDOM;
    }
    case 'hyper/component': {
      console.warn(
        'DEPRECATED: If your plugin requires `hyper/component`, it must requires `react.PureComponent` instead and bundle `react` as a dependency'
      );
      return PureComponent;
    }
    case 'hyper/notify': {
      return notify;
    }
    case 'hyper/Notification': {
      return Notification;
    }
    case 'hyper/decorate': {
      return decorate;
    }
    case 'child_process': {
      return process.platform === 'darwin' ? IPCChildProcess : ChildProcess;
    }
    default: {
      return originalLoad.call(this, path, parent, isMain);
    }
  }
};

const clearModulesCache = () => {
  // the fs locations where user plugins are stored
  const {path, localPath} = getRemotePlugins().getBasePaths();

  // trigger unload hooks
  modules.forEach((mod) => {
    if (mod.onRendererUnload) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-call
      mod.onRendererUnload(runtimeGlobal.window ?? globalThis);
    }
  });

  // clear require cache
  const pluginRequire = getRuntimeRequire();
  for (const entry in pluginRequire.cache) {
    if (entry.indexOf(path) === 0 || entry.indexOf(localPath) === 0) {
      // `window.require` resolves the Electron runtime module cache.
      delete pluginRequire.cache[entry];
    }
  }
};

const getPluginName = (path: string) => pathModule.basename(path);

const getPluginVersion = (path: string): string | null => {
  let version: string | null = null;
  try {
    const packageMetadata: unknown = getRuntimeRequire()(pathModule.resolve(path, 'package.json'));
    version =
      isObject(packageMetadata) && 'version' in packageMetadata && isString(packageMetadata.version)
        ? packageMetadata.version
        : null;
  } catch {
    console.warn(`No package.json found in ${path}`);
  }
  return version;
};

const initializePluginCaches = () => {
  connectors = {
    Terms: {state: [], dispatch: []},
    Header: {state: [], dispatch: []},
    Hyper: {state: [], dispatch: []},
    Notifications: {state: [], dispatch: []},
    Settings: {state: [], dispatch: []}
  };
  uiReducers = [];
  middlewares = [];
  sessionsReducers = [];
  termGroupsReducers = [];
  tabPropsDecorators = [];
  tabsPropsDecorators = [];
  termPropsDecorators = [];
  termGroupPropsDecorators = [];

  propsDecorators = {
    getTermProps: termPropsDecorators,
    getTabProps: tabPropsDecorators,
    getTabsProps: tabsPropsDecorators,
    getTermGroupProps: termGroupPropsDecorators
  };

  reducersDecorators = {
    reduceUI: uiReducers,
    reduceSessions: sessionsReducers,
    reduceTermGroups: termGroupsReducers
  };
};

const registerDeprecatedHooks = (mod: hyperPlugin) => {
  // mapHyperTermState mapping for backwards compatibility with hyperterm
  if (mod.mapHyperTermState) {
    mod.mapHyperState = mod.mapHyperTermState;
    console.error('mapHyperTermState is deprecated. Use mapHyperState instead.');
  }

  // mapHyperTermDispatch mapping for backwards compatibility with hyperterm
  if (mod.mapHyperTermDispatch) {
    mod.mapHyperDispatch = mod.mapHyperTermDispatch;
    console.error('mapHyperTermDispatch is deprecated. Use mapHyperDispatch instead.');
  }
};

const registerSimpleHooks = (mod: hyperPlugin) => {
  const simpleHooks: Array<{hook: keyof hyperPlugin; target: unknown[]}> = [
    {hook: 'middleware', target: middlewares},
    {hook: 'reduceUI', target: uiReducers},
    {hook: 'reduceSessions', target: sessionsReducers},
    {hook: 'reduceTermGroups', target: termGroupsReducers},
    {hook: 'getTermGroupProps', target: termGroupPropsDecorators},
    {hook: 'getTermProps', target: termPropsDecorators},
    {hook: 'getTabProps', target: tabPropsDecorators},
    {hook: 'getTabsProps', target: tabsPropsDecorators}
  ];

  simpleHooks.forEach(({hook, target}) => {
    const pluginHook = mod[hook];
    if (pluginHook) {
      target.push(pluginHook);
    }
  });
};

const registerConnectorHooks = (mod: hyperPlugin) => {
  const connectorHooks: Array<{
    stateHook: keyof hyperPlugin;
    dispatchHook: keyof hyperPlugin;
    connector: keyof typeof connectors;
  }> = [
    {stateHook: 'mapTermsState', dispatchHook: 'mapTermsDispatch', connector: 'Terms'},
    {stateHook: 'mapHeaderState', dispatchHook: 'mapHeaderDispatch', connector: 'Header'},
    {stateHook: 'mapHyperState', dispatchHook: 'mapHyperDispatch', connector: 'Hyper'},
    {
      stateHook: 'mapNotificationsState',
      dispatchHook: 'mapNotificationsDispatch',
      connector: 'Notifications'
    }
  ];

  connectorHooks.forEach(({stateHook, dispatchHook, connector}) => {
    const stateDecorator = mod[stateHook];
    if (stateDecorator) {
      connectors[connector].state.push(stateDecorator);
    }

    const dispatchDecorator = mod[dispatchHook];
    if (dispatchDecorator) {
      connectors[connector].dispatch.push(dispatchDecorator);
    }
  });
};

const registerPluginHooks = (mod: hyperPlugin, pluginName: string, pluginVersion: string | null) => {
  ObjectTypedKeys(mod).forEach((i) => {
    if (!Object.hasOwn(mod, i)) {
      return;
    }

    const pluginHook = mod[i];
    if (isPluginHook(pluginHook)) {
      pluginHook._pluginName = pluginName;
      pluginHook._pluginVersion = pluginVersion;
    }
  });

  registerDeprecatedHooks(mod);
  registerSimpleHooks(mod);
  registerConnectorHooks(mod);

  if (mod.onRendererWindow) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call
    mod.onRendererWindow(globalThis);
  }

  if (isFunction(mod.getTabDecorationProviders)) {
    try {
      const providerList = mod.getTabDecorationProviders();
      registerProvidersFromPlugin(pluginName, providerList);
    } catch (error) {
      notify(
        'Plugin error',
        `${pluginName}: Error occurred in \`getTabDecorationProviders\`. Check Developer Tools for details.`,
        {
          error: error
        }
      );
    }
  }

  console.log(`Plugin ${pluginName} (${pluginVersion}) loaded.`);
};

const loadPluginModule = (pluginPath: string, loadedPlugins: string[]): hyperPlugin | undefined => {
  if (!loadedPlugins.includes(pathModule.basename(pluginPath))) {
    return undefined;
  }

  const pluginName = getPluginName(pluginPath);
  const pluginVersion = getPluginVersion(pluginPath);
  let mod: hyperPlugin;

  // window.require allows us to ensure this doesn't get
  // in the way of our build
  try {
    mod = getRuntimeRequire()(pluginPath);
  } catch (error) {
    notify(
      'Plugin load error',
      `"${pluginName}" failed to load in the renderer process. Check Developer Tools for details.`,
      {
        error: error
      }
    );
    return undefined;
  }

  registerPluginHooks(mod, pluginName, pluginVersion);
  return mod;
};

const loadModules = () => {
  console.log('(re)loading renderer plugins');
  const paths = getRemotePlugins().getPaths();
  tabDecorationProviders.clear();
  registerRuntimeTabDecorationProviders();

  initializePluginCaches();

  const loadedPlugins = getRemotePlugins()
    .getLoadedPluginVersions()
    .map((plugin: LoadedPluginVersion) => plugin.name);
  modules = [...paths.plugins, ...paths.localPlugins].flatMap((pluginPath: string) => {
    const mod = loadPluginModule(pluginPath, loadedPlugins);
    return mod ? [mod] : [];
  });

  const deprecatedPlugins = getRemotePlugins().getDeprecatedConfig();
  Object.keys(deprecatedPlugins).forEach((name) => {
    const {css} = deprecatedPlugins[name];
    if (css.length > 0) {
      console.warn(`Warning: "${name}" plugin uses some deprecated CSS classes (${css.join(', ')}).`);
    }
  });
};

// Electron exposes `window.require` in the renderer. Keep importing reducers
// safe in Node tooling that has no renderer plugin runtime.
if (isFunction(runtimeGlobal.window?.require)) {
  loadModules();
} else {
  initializePluginCaches();
  tabDecorationProviders.clear();
  registerRuntimeTabDecorationProviders();
}

export function reload() {
  clearModulesCache();
  loadModules();
  // trigger re-decoration when components
  // get re-rendered
  decorated = {};
}

export const subscribeTabDecorationUpdates = (listener: () => void) => {
  return subscribeTabDecorationProviderChanges(listener);
};

function getProps<T extends object>(name: keyof typeof propsDecorators, props: T, ...fnArgs: unknown[]): T {
  const decorators = propsDecorators[name];
  let props_: T | undefined;

  decorators.forEach((fn) => {
    let ret_;

    if (!props_) {
      props_ = Object.assign({}, props);
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-call
      ret_ = fn(...fnArgs, props_);
    } catch (error) {
      notify('Plugin error', `${fn._pluginName}: Error occurred in \`${name}\`. Check Developer Tools for details.`, {
        error: error
      });
      return;
    }

    if (!isObject(ret_)) {
      notify('Plugin error', `${fn._pluginName}: Invalid return value of \`${name}\` (object expected).`);
      return;
    }

    // SAFETY: Plugin prop hooks promise to preserve the decorated prop shape;
    // the object guard above rejects values outside that broad contract.
    props_ = ret_ as T;
  });

  return props_ || props;
}

export function getTermGroupProps<T extends Assignable<TermGroupOwnProps, T>>(
  uid: string,
  parentProps: unknown,
  props: T
): T {
  return getProps('getTermGroupProps', props, uid, parentProps);
}

export function getTermProps<T extends Assignable<TermProps, T>>(uid: string, parentProps: unknown, props: T): T {
  return getProps('getTermProps', props, uid, parentProps);
}

export function getTabsProps<T extends Assignable<TabsProps, T>>(parentProps: unknown, props: T): T {
  return getProps('getTabsProps', props, parentProps);
}

/**
 * Decorates a tab's props with its resolved decoration and strip position.
 *
 * The return type names the two fields this function adds rather than
 * returning `T` alone: callers and tests read `tabIndex` straight off the
 * result, and an honest return type is what lets them do so without a cast.
 */
export function getTabProps<T extends Assignable<TabProps, T>>(
  tab: TabLike,
  parentProps: ParentPropsLike,
  props: T
): T & {tabDecoration: TabDecoration; tabIndex: number} {
  const decoration = resolveTabDecoration(getTabDecorationContext(tab));
  const decoratedProps = {
    ...props,
    tabDecoration: decoration,
    tabIndex: tab.tabIndex
  };
  if (decoration.title) {
    decoratedProps.text = decoration.title;
  }

  return getProps('getTabProps', decoratedProps, tab, parentProps);
}

// connects + decorates a class
// plugins can override mapToState, dispatchToProps
// and the class gets decorated (proxied)
export function connect<StateProps extends Record<string, unknown>, DispatchProps extends Record<string, unknown>>(
  stateFn: (state: HyperState) => StateProps,
  dispatchFn: (dispatch: HyperDispatch) => DispatchProps,
  c: null | undefined,
  d: ConnectOptions = {}
) {
  return <P extends Record<string, unknown>>(
    Class: ComponentType<P & StateProps & DispatchProps>,
    name: keyof typeof connectors
  ) => {
    return reduxConnect(
      (state: HyperState) => {
        let ret = stateFn(state);
        connectors[name].state.forEach((fn) => {
          let ret_;

          try {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-call
            ret_ = fn(state, ret);
          } catch (error) {
            notify(
              'Plugin error',
              `${fn._pluginName}: Error occurred in \`map${name}State\`. Check Developer Tools for details.`,
              {error: error}
            );
            return;
          }

          if (!isObject(ret_)) {
            notify('Plugin error', `${fn._pluginName}: Invalid return value of \`map${name}State\` (object expected).`);
            return;
          }

          // SAFETY: Plugin connector hooks follow the map-state props contract
          // declared by the public Hyper plug-in API.
          ret = ret_ as StateProps;
        });
        return ret;
      },
      (dispatch: HyperDispatch) => {
        let ret = dispatchFn(dispatch);
        connectors[name].dispatch.forEach((fn) => {
          let ret_;

          try {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-call
            ret_ = fn(dispatch, ret);
          } catch (error) {
            notify(
              'Plugin error',
              `${fn._pluginName}: Error occurred in \`map${name}Dispatch\`. Check Developer Tools for details.`,
              {error: error}
            );
            return;
          }

          if (!isObject(ret_)) {
            notify(
              'Plugin error',
              `${fn._pluginName}: Invalid return value of \`map${name}Dispatch\` (object expected).`
            );
            return;
          }

          // SAFETY: Plugin connector hooks follow the map-dispatch props
          // contract declared by the public Hyper plug-in API.
          ret = ret_ as DispatchProps;
        });
        return ret;
      },
      c,
      d
    )(
      // @ts-expect-error react-redux connect does not type decorated components with explicit props.
      decorate(Class, name)
    );
  };
}

const decorateReducer: DecorateReducer = <T extends keyof typeof reducersDecorators>(
  name: T,
  fn: ErasedReducerValue
) => {
  const reducers = reducersDecorators[name];
  return (state: ErasedReducerValue, action: HyperActions) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call
    let state_ = fn(state, action);

    reducers.forEach((pluginReducer) => {
      let state__;

      try {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call
        state__ = pluginReducer(state_, action);
      } catch (error) {
        notify('Plugin error', `${fn._pluginName}: Error occurred in \`${name}\`. Check Developer Tools for details.`, {
          error: error
        });
        return;
      }

      if (!isObject(state__)) {
        notify('Plugin error', `${fn._pluginName}: Invalid return value of \`${name}\`.`);
        return;
      }

      state_ = state__;
    });

    return state_;
  };
};

export function decorateTermGroupsReducer(fn: ITermGroupReducer) {
  return decorateReducer('reduceTermGroups', fn);
}

export function decorateUIReducer(fn: IUiReducer) {
  return decorateReducer('reduceUI', fn);
}

export function decorateSessionsReducer(fn: ISessionReducer) {
  return decorateReducer('reduceSessions', fn);
}

// redux middleware generator
export const middleware: Middleware<{}, HyperState, Dispatch<HyperActions>> = (store) => (next) => (action) => {
  const nextMiddleware = (remaining: Middleware[]) => (action_: unknown) =>
    remaining.length > 0 ? remaining[0](store)(nextMiddleware(remaining.slice(1)))(action_) : next(action_);
  return nextMiddleware(middlewares)(action);
};
