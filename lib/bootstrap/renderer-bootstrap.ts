/** @file Extracts renderer bootstrap wiring into injectable helpers for tests. */
import type {configOptions} from '@shared/types/config';
import {asSessionId, type RendererEvents} from '@shared/types/common';
import type {RendererCommandTransport} from '@shared/types/transport';
import {z} from 'zod';
import type {HyperDispatch} from '../../typings/hyper';

import type {OutputRegistry} from '../utils/output-registry';
import type {OutputWriteDiagnosticsPort} from '../utils/output-write-diagnostics';

const noop = () => {};

export type AddSessionDataParams = {uid: string; data: string; outputBytes?: number};
export type SendSessionDataParams = {uid: string | null; data: string; escaped?: boolean};
export type AddNotificationParams = {text: string; url?: string | null; dismissable?: boolean};
export type UpdateAvailableParams = {
  releaseName: string;
  notes: string;
  releaseUrl: string;
  canInstall: boolean;
};

type StoreState = {
  ui: {
    bellSound: string | null;
    bellSoundURL?: string | null;
  };
  /** The settings surface owns input while `isActive`; terminal requests wait. */
  settingsTab: {
    isActive: boolean;
  };
};

type StoreLike = {
  dispatch: HyperDispatch;
  getState: () => StoreState;
};

type ConfigModuleLike = {
  getConfig: () => configOptions;
  subscribe: (listener: () => void) => undefined | (() => void);
};

type PluginModuleLike = {
  reload: () => void;
};

type WindowGlobalsLike = {
  config?: unknown;
  plugins?: unknown;
  rpc?: unknown;
  store?: unknown;
};

type MountResult =
  | {
      unmount?: () => void;
    }
  | undefined;

type BootstrapActionModules = {
  addNotificationMessage: typeof import('../actions/notifications').addNotificationMessage;
  init: typeof import('../actions/index').default;
  loadConfig: typeof import('../actions/config').loadConfig;
  reloadConfig: typeof import('../actions/config').reloadConfig;
  sessionActions: Pick<
    typeof import('../actions/sessions'),
    'addSession' | 'addSessionData' | 'sendSessionData' | 'openSearch' | 'closeSearch' | 'clearActiveSession'
  >;
  termGroupActions: Pick<
    typeof import('../actions/term-groups'),
    'requestTermGroup' | 'requestHorizontalSplit' | 'requestVerticalSplit' | 'exitActiveTermGroup' | 'ptyExitTermGroup'
  >;
  uiActions: Pick<
    typeof import('../actions/ui'),
    | 'setFontSmoothing'
    | 'resetFontSize'
    | 'increaseFontSize'
    | 'decreaseFontSize'
    | 'moveLeft'
    | 'moveRight'
    | 'moveTo'
    | 'moveToNextPane'
    | 'moveToPreviousPane'
    | 'openFile'
    | 'openSSH'
    | 'windowGeometryUpdated'
    | 'windowMove'
    | 'enterFullScreen'
    | 'leaveFullScreen'
  >;
  updaterActions: Pick<typeof import('../actions/updater'), 'updateAvailable'>;
  settingsTabActions: Pick<typeof import('../actions/tab-strip'), 'openSettingsTab' | 'closeSettingsTab'>;
};

type WindowLike = WindowGlobalsLike &
  typeof globalThis & {
    document: Document;
  };

export type RendererBootstrapDependencies<Store extends StoreLike = StoreLike> = {
  outputs: OutputRegistry;
  outputDiagnostics: OutputWriteDiagnosticsPort;
  actions: BootstrapActionModules;
  config: ConfigModuleLike;
  configureStore: () => Store;
  getBase64FileData: (path: string) => Promise<string | null>;
  mountApp: (store: Store) => MountResult;
  platform: NodeJS.Platform;
  plugins: PluginModuleLike;
  rpc: unknown;
  transport: RendererCommandTransport;
  webFrame?: {
    setZoomFactor: (zoomFactor: number) => void;
  };
  windowObject: WindowLike;
};

type RendererBootstrapHandle = {
  dispose: () => void;
  store: StoreLike;
};

type PayloadRendererEvent = {
  [Event in keyof RendererEvents]: RendererEvents[Event] extends never ? never : Event;
}[keyof RendererEvents];

const sessionIdSchema = z.custom<NonNullable<RendererEvents['session exit']['uid']>>(
  (value): value is NonNullable<RendererEvents['session exit']['uid']> => z.string().min(1).safeParse(value).success,
  'Expected a non-empty session id string.'
);
const profileIdSchema = z.custom<RendererEvents['session add']['profile']>(
  (value): value is RendererEvents['session add']['profile'] => z.string().min(1).safeParse(value).success,
  'Expected a non-empty profile id string.'
);
const splitRequestParamsSchema = z.object({
  activeUid: sessionIdSchema.optional(),
  profile: profileIdSchema.optional()
});
type RendererEventSchemaMap = {
  [Event in PayloadRendererEvent]?: z.ZodType<RendererEvents[Event]>;
};

const asRendererEventSchema = <Event extends PayloadRendererEvent>(
  schema: z.ZodType<unknown>
): z.ZodType<RendererEvents[Event]> =>
  schema.transform((value) => {
    // SAFETY: The schema validates this event's runtime shape. The repository's
    // typecheck config disables strictNullChecks, which prevents Zod from
    // inferring required nullable fields as required properties.
    return value as RendererEvents[Event];
  });

const rendererEventSchemas: RendererEventSchemaMap = {
  'add notification': z.object({
    text: z.string(),
    url: z.string().nullable().default(null),
    dismissable: z.boolean().default(true)
  }),
  'update available': z.object({
    releaseNotes: z.string(),
    releaseName: z.string(),
    releaseUrl: z.string(),
    canInstall: z.boolean()
  }),
  'open ssh': z.custom<RendererEvents['open ssh']>(
    (value): value is RendererEvents['open ssh'] => z.record(z.string(), z.json()).safeParse(value).success,
    'Expected a parsed SSH URL payload object.'
  ),
  'open file': z.object({path: z.string()}),
  'move jump req': z.union([z.number(), z.literal('last')]),
  'split request horizontal': splitRequestParamsSchema,
  'split request vertical': splitRequestParamsSchema,
  'termgroup add req': splitRequestParamsSchema,
  'settings open req': z.object({keepThroughInitialSession: z.boolean()}),
  'session add': asRendererEventSchema<'session add'>(
    z.object({
      uid: sessionIdSchema,
      rows: z.number().nullable().optional(),
      cols: z.number().nullable().optional(),
      splitDirection: z.enum(['HORIZONTAL', 'VERTICAL']).optional(),
      shell: z.string().nullable(),
      pid: z.number().nullable(),
      activeUid: sessionIdSchema.optional(),
      profile: profileIdSchema
    })
  ),
  'session output barrier': asRendererEventSchema<'session output barrier'>(
    z.object({uid: sessionIdSchema, token: z.number().int().nonnegative(), bytes: z.number().int().nonnegative()})
  ),
  'session data': z.string().min(36, {error: 'Expected session data to include a 36-character uid prefix.'}),
  'session exit': z.object({uid: sessionIdSchema}),
  'windowGeometry change': z.object({isMaximized: z.boolean()}),
  move: z.object({
    bounds: z.object({
      x: z.number(),
      y: z.number()
    })
  }),
  'session data send': asRendererEventSchema<'session data send'>(
    z.object({
      uid: sessionIdSchema.nullable(),
      data: z.string(),
      escaped: z.boolean().optional()
    })
  )
};

const hasRendererEventSchema = <Event extends keyof RendererEvents>(
  event: Event
): event is Event & PayloadRendererEvent => Object.hasOwn(rendererEventSchemas, event);

const safeInvoke = (label: string, cleanup: () => void, errors: unknown[]): void => {
  try {
    cleanup();
  } catch (error) {
    console.error(`Renderer bootstrap cleanup failed during ${label}.`, error);
    errors.push(error);
  }
};

const cleanupTransportListenerRemovers = (
  removers: Array<() => void>,
  label: 'transport listener removal' | 'transport listener removal (rollback)'
): unknown[] => {
  const cleanupErrors: unknown[] = [];
  for (const remove of [...removers].toReversed()) {
    safeInvoke(label, remove, cleanupErrors);
  }
  return cleanupErrors;
};

type RendererTransportRegistrationDependencies = {outputs: OutputRegistry} & Pick<
  RendererBootstrapDependencies,
  'actions' | 'plugins' | 'transport' | 'outputDiagnostics'
> & {
    store: StoreLike;
  };

type RendererTransportRegister = <Event extends keyof RendererEvents>(
  event: Event,
  listener: (payload: RendererEvents[Event]) => void
) => void;

const registerRendererTransportEventHandlers = (
  register: RendererTransportRegister,
  {actions, plugins, store, transport, outputs, outputDiagnostics}: RendererTransportRegistrationDependencies
): void => {
  /** Whether the settings tab, not a terminal, owns input right now. */
  const isSettingsSurfaceActive = (): boolean => store.getState().settingsTab.isActive;

  /**
   * Registers a request that acts on the active terminal session.
   *
   * The renderer's command gate already drops these commands while settings
   * owns input, but the main process's menus send the equivalent request
   * straight to the window, bypassing that gate. Applying the same rule here
   * keeps a hidden terminal's buffer, search, and cursor untouched until the
   * user returns to it.
   */
  const registerTerminalRequest = <Event extends keyof RendererEvents>(
    event: Event,
    listener: (payload: RendererEvents[Event]) => void
  ): void => {
    register(event, (payload) => {
      if (isSettingsSurfaceActive()) {
        return;
      }
      listener(payload);
    });
  };

  register('ready', () => {
    store.dispatch(actions.init());
    store.dispatch(actions.uiActions.setFontSmoothing());
  });
  register('session add', (data) => {
    outputs.ensureSession(data.uid);
    store.dispatch(actions.sessionActions.addSession(data));
  });
  register('session data', (data) => {
    const uid = data.slice(0, 36);
    const content = data.slice(36);
    const reservation = outputs.reserveSourceBytes(uid, content);
    if (reservation.kind === 'refused') {
      if (reservation.reason === 'invalid') outputDiagnostics.rejectOutputOffset();
      if (reservation.reason === 'exhausted') {
        outputs.close(uid);
        outputDiagnostics.reportOffsetExhaustion();
        transport.emit('exit', {uid: asSessionId(uid)});
      }
      return;
    }
    store.dispatch(actions.sessionActions.addSessionData({uid, data: content, outputBytes: reservation.total}));
  });
  register('session data send', ({uid, data, escaped}) => {
    store.dispatch(actions.sessionActions.sendSessionData({uid, data, escaped}));
  });
  register('session output barrier', ({uid, token, bytes}) => {
    outputs.lookup(uid)?.barrier(token, bytes);
  });
  register('session exit', ({uid}) => {
    outputs.close(uid);
    store.dispatch(actions.termGroupActions.ptyExitTermGroup(uid));
  });
  register('termgroup close req', () => {
    // The main-menu Close reaches the renderer directly, so it must apply the
    // same rule as the `pane:close` command: a Close while settings owns the
    // surface closes the tab, never the terminal behind it.
    store.dispatch(
      isSettingsSurfaceActive()
        ? actions.settingsTabActions.closeSettingsTab()
        : actions.termGroupActions.exitActiveTermGroup()
    );
  });
  register('settings open req', ({keepThroughInitialSession}) => {
    store.dispatch(actions.settingsTabActions.openSettingsTab({keepThroughInitialSession}));
  });
  registerTerminalRequest('session clear req', () => {
    store.dispatch(actions.sessionActions.clearActiveSession());
  });
  registerTerminalRequest('session move word left req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1Bb'}));
  });
  registerTerminalRequest('session move word right req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1Bf'}));
  });
  registerTerminalRequest('session move line beginning req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1BOH'}));
  });
  registerTerminalRequest('session move line end req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1BOF'}));
  });
  registerTerminalRequest('session del word left req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1B\x7F'}));
  });
  registerTerminalRequest('session del word right req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1Bd'}));
  });
  registerTerminalRequest('session del line beginning req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1Bw'}));
  });
  registerTerminalRequest('session del line end req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x10B'}));
  });
  registerTerminalRequest('session break req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x03'}));
  });
  registerTerminalRequest('session stop req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1A'}));
  });
  registerTerminalRequest('session quit req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x1C'}));
  });
  registerTerminalRequest('session tmux req', () => {
    store.dispatch(actions.sessionActions.sendSessionData({uid: null, data: '\x02'}));
  });
  registerTerminalRequest('session search', () => {
    store.dispatch(actions.sessionActions.openSearch());
  });
  registerTerminalRequest('session search close', () => {
    store.dispatch(actions.sessionActions.closeSearch());
  });
  register('termgroup add req', ({activeUid, profile}) => {
    store.dispatch(actions.termGroupActions.requestTermGroup({activeUid, profile}));
  });
  // Splitting and pane navigation act on the terminal the settings tab hides,
  // and their commands are gated on the settings surface. The main-process
  // menu reaches these requests directly, so the same rule applies here.
  registerTerminalRequest('split request horizontal', ({activeUid, profile}) => {
    store.dispatch(actions.termGroupActions.requestHorizontalSplit({activeUid, profile}));
  });
  registerTerminalRequest('split request vertical', ({activeUid, profile}) => {
    store.dispatch(actions.termGroupActions.requestVerticalSplit({activeUid, profile}));
  });
  register('reset fontSize req', () => {
    store.dispatch(actions.uiActions.resetFontSize());
  });
  register('increase fontSize req', () => {
    store.dispatch(actions.uiActions.increaseFontSize());
  });
  register('decrease fontSize req', () => {
    store.dispatch(actions.uiActions.decreaseFontSize());
  });
  register('move left req', () => {
    store.dispatch(actions.uiActions.moveLeft());
  });
  register('move right req', () => {
    store.dispatch(actions.uiActions.moveRight());
  });
  register('move jump req', (index) => {
    store.dispatch(actions.uiActions.moveTo(index));
  });
  registerTerminalRequest('next pane req', () => {
    store.dispatch(actions.uiActions.moveToNextPane());
  });
  registerTerminalRequest('prev pane req', () => {
    store.dispatch(actions.uiActions.moveToPreviousPane());
  });
  register('open file', ({path}) => {
    store.dispatch(actions.uiActions.openFile(path));
  });
  register('open ssh', (parsedUrl) => {
    store.dispatch(actions.uiActions.openSSH(parsedUrl));
  });
  register('update available', ({releaseName, releaseNotes, releaseUrl, canInstall}) => {
    store.dispatch(actions.updaterActions.updateAvailable({releaseName, notes: releaseNotes, releaseUrl, canInstall}));
  });
  register('move', (window) => {
    store.dispatch(actions.uiActions.windowMove(window));
  });
  register('windowGeometry change', (data) => {
    store.dispatch(actions.uiActions.windowGeometryUpdated(data));
  });
  register('add notification', ({text, url, dismissable}) => {
    store.dispatch(actions.addNotificationMessage({text, url, dismissable}));
  });
  register('enter full screen', () => {
    store.dispatch(actions.uiActions.enterFullScreen());
  });
  register('leave full screen', () => {
    store.dispatch(actions.uiActions.leaveFullScreen());
  });
  register('reload', () => {
    plugins.reload();
  });
};

/**
 * Sets the historical Linux zoom factor so Electron 40 preserves renderer size
 * expectations.
 */
export const configureRendererZoom = ({
  platform,
  webFrame
}: Pick<RendererBootstrapDependencies, 'platform' | 'webFrame'>): void => {
  if (platform === 'linux') {
    webFrame?.setZoomFactor(1.2);
  }
};

/**
 * Exposes renderer singletons through lazy window properties to preserve
 * existing runtime globals.
 */
export const exposeRendererGlobals = ({
  config,
  plugins,
  rpc,
  store,
  windowObject
}: {
  config: ConfigModuleLike;
  plugins: PluginModuleLike;
  rpc: unknown;
  store: StoreLike;
  windowObject: WindowGlobalsLike;
}): (() => void) => {
  const values = {store, rpc, config, plugins};
  const keys = ['store', 'rpc', 'config', 'plugins'] as const;
  const previousDescriptors = {
    store: Object.getOwnPropertyDescriptor(windowObject, 'store'),
    rpc: Object.getOwnPropertyDescriptor(windowObject, 'rpc'),
    config: Object.getOwnPropertyDescriptor(windowObject, 'config'),
    plugins: Object.getOwnPropertyDescriptor(windowObject, 'plugins')
  };

  const restoreProperties = () => {
    for (const key of keys) {
      const previousDescriptor = previousDescriptors[key];
      if (previousDescriptor) {
        Object.defineProperty(windowObject, key, previousDescriptor);
      } else {
        delete windowObject[key];
      }
    }
  };

  try {
    for (const key of keys) {
      Object.defineProperty(windowObject, key, {
        configurable: true,
        get: () => values[key]
      });
    }
  } catch (error) {
    restoreProperties();
    throw error;
  }

  return restoreProperties;
};

/**
 * Initializes config state and keeps bell-sound hydration aligned with later
 * config change events.
 */
const isBellSoundEnabled = (config: configOptions): config is configOptions & {bellSoundURL: string} =>
  typeof config.bell === 'string' && config.bell.toUpperCase() === 'SOUND' && Boolean(config.bellSoundURL);

export const initializeRendererConfig = ({
  actions,
  config,
  getBase64FileData,
  store
}: Pick<RendererBootstrapDependencies, 'actions' | 'config' | 'getBase64FileData'> & {
  store: StoreLike;
}): (() => void) => {
  let activeBellSoundRequest = 0;
  let disposed = false;

  const fetchFileData = (configData: configOptions) => {
    const requestId = ++activeBellSoundRequest;
    const configInfo: configOptions = {...configData, bellSound: null};
    if (!isBellSoundEnabled(configInfo)) {
      store.dispatch(actions.reloadConfig(configInfo));
      return;
    }

    void getBase64FileData(configInfo.bellSoundURL)
      .catch(() => null)
      .then((base64FileData) => {
        if (disposed || requestId !== activeBellSoundRequest) {
          return;
        }
        if (config.getConfig().bellSoundURL !== configInfo.bellSoundURL) {
          return;
        }

        // Prepend "base64," so xterm.js can decode the in-memory bell sound.
        const bellSound = base64FileData == null ? null : `base64,${base64FileData}`;
        configInfo.bellSound = bellSound;
        store.dispatch(actions.reloadConfig(configInfo));
      });
  };

  store.dispatch(actions.loadConfig(config.getConfig()));
  fetchFileData(config.getConfig());

  const unsubscribe =
    config.subscribe(() => {
      const currentUi = store.getState().ui;
      const nextConfig = config.getConfig();
      const configInfo: configOptions = {...nextConfig, bellSound: currentUi.bellSound};
      if (!isBellSoundEnabled(nextConfig)) {
        configInfo.bellSound = null;
        store.dispatch(actions.reloadConfig(configInfo));
        return;
      }

      if (currentUi.bellSoundURL !== configInfo.bellSoundURL || currentUi.bellSound == null) {
        fetchFileData(configInfo);
      } else {
        store.dispatch(actions.reloadConfig(configInfo));
      }
    }) ?? (() => {});

  return () => {
    disposed = true;
    activeBellSoundRequest += 1;
    unsubscribe();
  };
};

/**
 * Registers renderer transport listeners and returns a cleanup hook that
 * removes them again, allowing deterministic test teardown.
 */
export const registerRendererTransportListeners = ({
  actions,
  plugins,
  store,
  transport,
  outputs,
  outputDiagnostics
}: Pick<RendererBootstrapDependencies, 'actions' | 'plugins' | 'transport' | 'outputs' | 'outputDiagnostics'> & {
  store: StoreLike;
}): (() => void) => {
  const removers: Array<() => void> = [];

  const register = <Event extends keyof RendererEvents>(
    event: Event,
    listener: (payload: RendererEvents[Event]) => void
  ) => {
    const schema: z.ZodType<RendererEvents[Event]> | undefined = hasRendererEventSchema(event)
      ? rendererEventSchemas[event]
      : undefined;
    const wrappedListener = (payload: RendererEvents[Event]) => {
      if (!schema) {
        listener(payload);
        return;
      }

      const parsedPayload = schema.safeParse(payload);
      if (!parsedPayload.success) {
        console.error(`Ignoring invalid renderer transport payload for "${event}".`, parsedPayload.error);
        return;
      }

      listener(parsedPayload.data);
    };

    const remove = () => {
      transport.off(event, wrappedListener);
    };
    removers.push(remove);
    transport.on(event, wrappedListener);
  };

  try {
    registerRendererTransportEventHandlers(register, {actions, plugins, store, transport, outputs, outputDiagnostics});
  } catch (error) {
    outputs.closeAll();
    const rollbackErrors = cleanupTransportListenerRemovers(removers, 'transport listener removal (rollback)');
    if (rollbackErrors.length > 0) {
      console.error(
        `Renderer transport listener registration rollback encountered ${rollbackErrors.length} cleanup error(s).`
      );
    }
    throw error;
  }

  return () => {
    outputs.closeAll();
    const cleanupErrors = cleanupTransportListenerRemovers(removers, 'transport listener removal');
    if (cleanupErrors.length === 1) {
      throw cleanupErrors[0];
    }
    if (cleanupErrors.length > 1) {
      throw new AggregateError(cleanupErrors, 'Renderer transport cleanup failed.');
    }
  };
};

// Keep a concise alias for test helpers and bootstrap-focused imports.
export const registerTransportListeners = registerRendererTransportListeners;

/**
 * Starts the renderer bootstrap flow with injectable dependencies so tests can
 * exercise the wiring without module-scope mocks.
 */
export const startRendererApplication = <Store extends StoreLike>(
  dependencies: RendererBootstrapDependencies<Store>
): RendererBootstrapHandle => {
  configureRendererZoom(dependencies);

  const store = dependencies.configureStore();
  let restoreWindowGlobals = noop;
  let unsubscribeConfig = noop;
  let removeTransportListeners = noop;
  let mountedApp: MountResult;

  try {
    restoreWindowGlobals = exposeRendererGlobals({
      config: dependencies.config,
      plugins: dependencies.plugins,
      rpc: dependencies.rpc,
      store,
      windowObject: dependencies.windowObject
    });
    unsubscribeConfig = initializeRendererConfig({
      actions: dependencies.actions,
      config: dependencies.config,
      getBase64FileData: dependencies.getBase64FileData,
      store
    });
    removeTransportListeners = registerRendererTransportListeners({
      actions: dependencies.actions,
      plugins: dependencies.plugins,
      store,
      transport: dependencies.transport,
      outputs: dependencies.outputs,
      outputDiagnostics: dependencies.outputDiagnostics
    });
    mountedApp = dependencies.mountApp(store);
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    safeInvoke('restoreWindowGlobals', restoreWindowGlobals, rollbackErrors);
    safeInvoke('removeTransportListeners', removeTransportListeners, rollbackErrors);
    safeInvoke('unsubscribeConfig', unsubscribeConfig, rollbackErrors);
    throw error;
  }

  return {
    store,
    dispose: () => {
      const cleanupErrors: unknown[] = [];
      safeInvoke(
        'mountedApp.unmount',
        () => {
          mountedApp?.unmount?.();
        },
        cleanupErrors
      );
      safeInvoke('restoreWindowGlobals', restoreWindowGlobals, cleanupErrors);
      safeInvoke('unsubscribeConfig', unsubscribeConfig, cleanupErrors);
      safeInvoke('removeTransportListeners', removeTransportListeners, cleanupErrors);

      if (cleanupErrors.length === 1) {
        throw cleanupErrors[0];
      }
      if (cleanupErrors.length > 1) {
        throw new AggregateError(cleanupErrors, 'Renderer bootstrap dispose failed.');
      }
    }
  };
};
