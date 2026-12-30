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

import React, {PureComponent} from 'react';
import type {ComponentType} from 'react';

// TODO: Should be updates to new async API https://medium.com/@nornagon/electrons-remote-module-considered-harmful-70d69500f31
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

import {getConfig as getRendererConfig, subscribe as subscribeRendererConfig} from './config';
import notify from './notify';
import {createDecoratorCounters} from './renderer-diagnostics';
import {
  loadDecoratorModule,
  reportDecoratorFailure,
  serialDecoratorLoader,
  stageDecorators,
  type DecoratorFailurePorts,
  type DecoratorLoadPorts,
  type StagedDecorator
} from './renderer-decorators';
import {ObjectTypedKeys} from './object';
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
type PluginConnector = {state: any[]; dispatch: any[]};
type PluginConnectorRegistry = Record<'Terms' | 'Header' | 'Hyper' | 'Notifications' | 'Settings', PluginConnector>;
type PluginPropsDecoratorRegistry = {
  getTermProps: any[];
  getTabProps: any[];
  getTabsProps: any[];
  getTermGroupProps: any[];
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
const componentHooks = [
  'decorateHeader',
  'decorateHyper',
  'decorateNotification',
  'decorateNotifications',
  'decorateSearchBox',
  'decorateSettings',
  'decorateSplitPane',
  'decorateTab',
  'decorateTabs',
  'decorateTerm',
  'decorateTermGroup',
  'decorateTerms'
] as const;
type ComponentHook = (typeof componentHooks)[number];
type BrowserPluginModule = hyperPlugin & Partial<Record<ComponentHook, PluginHook>>;

import {readWindowOrThrow, hasBridge} from '../transport/window-bridge';
let modules: StagedDecorator<BrowserPluginModule>[] = [];
const decoratorCounters = createDecoratorCounters();
const decoratorFailurePorts: DecoratorFailurePorts & {readonly notify: typeof notify} = {
  notify,
  counters: decoratorCounters,
  warn: (...details) => console.warn(...details)
};
const decoratorLoadPorts: DecoratorLoadPorts = {
  ...decoratorFailurePorts,
  loadModule: loadDecoratorModule
};

// cache of decorated components
let decorated: Partial<Record<string, React.ComponentClass<any>>> = {};

// various caches extracted of the plugin methods
let connectors: PluginConnectorRegistry;
let middlewares: Middleware[];
let uiReducers: IUiReducer[];
let sessionsReducers: ISessionReducer[];
let termGroupsReducers: ITermGroupReducer[];
let tabPropsDecorators: any[];
let tabsPropsDecorators: any[];
let termPropsDecorators: any[];
let termGroupPropsDecorators: any[];
let propsDecorators: PluginPropsDecoratorRegistry;
let reducersDecorators: PluginReducerDecoratorRegistry;

const buildProviderId = (pluginName: string, providerId: string): TabDecorationProviderId =>
  asTabDecorationProviderId(`${pluginName}.${providerId}`);

const isPluginHook = (value: unknown): value is PluginHook => typeof value === 'function';

const isRenderableComponent = <P>(value: unknown): value is React.ComponentClass<P> => {
  if (typeof value !== 'function') return false;
  const prototype = Object.getOwnPropertyDescriptor(value, 'prototype')?.value;
  if (!isObject(prototype) || !('render' in prototype)) return false;
  return isFunction(prototype.render);
};

const rendererDecorator = (mod: BrowserPluginModule, method: string): PluginHook | undefined => {
  const key = componentHooks.find((hook) => hook === method);
  return key ? mod[key] : undefined;
};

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
function exposeDecorated<P extends Record<string, any>>(
  Component_: React.ComponentType<P>
): React.ComponentClass<P, unknown> {
  return class DecoratedComponent extends React.Component<P> {
    onRef = (decorated_: any) => {
      if (this.props.onDecorated) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-call
          this.props.onDecorated(decorated_);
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

function getDecorated<P extends Record<string, any>>(
  parent: React.ComponentType<P>,
  name: string
): React.ComponentClass<P> {
  if (!decorated[name]) {
    let class_ = exposeDecorated(parent);
    class_.displayName = `_exposeDecorated(${name})`;

    modules.forEach(({mod}) => {
      const method = `decorate${name}`;
      const fn = rendererDecorator(mod, method);

      if (fn) {
        try {
          const decoratedCandidate = fn(class_, {React, PureComponent, Notification, notify});
          if (!isRenderableComponent<P>(decoratedCandidate)) {
            notify(
              'Plugin error',
              `${fn._pluginName}: Invalid return value of \`${method}\`. No \`render\` method found. Please return a \`React.Component\`.`
            );
            return;
          }

          decoratedCandidate.displayName = `${fn._pluginName}(${name})`;
          class_ = decoratedCandidate;
        } catch (error) {
          notify(
            'Plugin error',
            `${fn._pluginName}: Error occurred in \`${method}\`. Check Developer Tools for details`,
            {error: error}
          );
          return;
        }
      }
    });

    decorated[name] = class_;
  }

  return decorated[name];
}

// for each component, we return a higher-order component
// that wraps with the higher-order components
// exposed by plugins
export function decorate<P extends Record<string, any>>(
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

const initializePlugin = (mod: hyperPlugin, pluginName: string, pluginVersion: string | null) => {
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

  if (mod.onRendererWindow) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call
    mod.onRendererWindow(globalThis);
  }
};

// Rebuild the hook tables even for retained modules whose resources remain live.
const registerPluginHooks = (mod: hyperPlugin, pluginName: string, pluginVersion: string | null) => {
  registerSimpleHooks(mod);
  registerConnectorHooks(mod);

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

initializePluginCaches();
tabDecorationProviders.clear();
registerRuntimeTabDecorationProviders();

function unloadRemovedDecorators(batch: readonly StagedDecorator<BrowserPluginModule>[]) {
  const incoming = new Set(batch.map(({mod}) => mod));
  for (const entry of modules) {
    if (incoming.has(entry.mod)) continue;
    try {
      entry.mod.onRendererUnload?.(globalThis);
    } catch (error) {
      reportDecoratorFailure({entry, phase: 'unload', error}, decoratorFailurePorts);
    }
  }
}

// No await between deactivating the old hooks and invalidating the component
// cache. A render while imports are pending still sees the complete old batch.
function commitDecorators(batch: readonly StagedDecorator<BrowserPluginModule>[]) {
  const active = new Set(modules.map(({mod}) => mod));
  unloadRemovedDecorators(batch);
  initializePluginCaches();
  tabDecorationProviders.clear();
  registerRuntimeTabDecorationProviders();
  modules = [];
  for (const entry of batch) {
    try {
      if (!active.has(entry.mod)) initializePlugin(entry.mod, entry.name, entry.version);
      registerPluginHooks(entry.mod, entry.name, entry.version);
      modules.push(entry);
    } catch (error) {
      reportDecoratorFailure({entry, phase: 'registration', error}, decoratorFailurePorts);
    }
  }
  decorated = {};
}

/** Example: await loadDecorators() before mounting the renderer. */
export const loadDecorators = serialDecoratorLoader(async () => {
  if (!hasBridge()) return;
  const {entries, deprecated} = readWindowOrThrow();
  const batch = await stageDecorators<BrowserPluginModule>(entries, notify, decoratorLoadPorts, modules);
  commitDecorators(batch);
  for (const [name, details] of Object.entries(deprecated)) {
    if (details.css.length > 0) decoratorFailurePorts.warn('Deprecated CSS in plugin', name, details.css);
  }
});

/** Example: await reload() to observe the newly committed component cache. */
export function reload() {
  return loadDecorators().catch((error: unknown) => {
    decoratorFailurePorts.warn('Renderer decorator reload failed', {...decoratorCounters.record('reload', error)});
    notify('Plugin load error', 'Cannot refresh browser decorators.');
  });
}

export const subscribeTabDecorationUpdates = (listener: () => void) => {
  return subscribeTabDecorationProviderChanges(listener);
};

function getProps(name: keyof typeof propsDecorators, props: any, ...fnArgs: any[]) {
  const decorators = propsDecorators[name];
  let props_: typeof props;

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

    props_ = ret_;
  });

  return props_ || props;
}

export function getTermGroupProps<T extends Assignable<TermGroupOwnProps, T>>(
  uid: string,
  parentProps: any,
  props: T
): T {
  return getProps('getTermGroupProps', props, uid, parentProps);
}

export function getTermProps<T extends Assignable<TermProps, T>>(uid: string, parentProps: any, props: T): T {
  return getProps('getTermProps', props, uid, parentProps);
}

export function getTabsProps<T extends Assignable<TabsProps, T>>(parentProps: any, props: T): T {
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

const decorateReducer: DecorateReducer = <T extends keyof typeof reducersDecorators>(name: T, fn: any) => {
  return (state: any, action: any) => {
    const reducers = reducersDecorators[name];
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call
    let state_ = fn(state, action);

    reducers.forEach((pluginReducer: any) => {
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
  const nextMiddleware = (remaining: Middleware[]) => (action_: any) =>
    remaining.length > 0 ? remaining[0](store)(nextMiddleware(remaining.slice(1)))(action_) : next(action_);
  return nextMiddleware(middlewares)(action);
};
