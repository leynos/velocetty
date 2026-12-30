/**
 * @file Subscribe to WebGL atlas events for one mounted pane and read their counters.
 * DOM and Canvas readers receive an empty snapshot because they own no WebGL atlas.
 */
import type {Page} from 'playwright';

type Dispose = {dispose: () => void};
type Subscribe = (fn: () => void) => Dispose;
// xterm 5.3 declarations omit removal events even when a packaged runtime exposes them.
type Atlas = {
  onRemoveTextureAtlasCanvas?: Subscribe;
  onChangeTextureAtlas?: Subscribe;
  onAddTextureAtlasCanvas?: Subscribe;
};

export type AtlasEventSnapshot = Readonly<{
  changed: number;
  added: number;
  removed: number;
  tracksRemoval: boolean;
  observable: boolean;
}>;
type MutableAtlasEventSnapshot = {-readonly [Key in keyof AtlasEventSnapshot]: AtlasEventSnapshot[Key]};

type FailureCode = 'missing-webgl-addon' | 'missing-atlas-change-event';
type SubscriptionState = {
  events: MutableAtlasEventSnapshot;
  subscriptions: Dispose[];
  failure: FailureCode | null;
  terminal: BrowserTerminal;
  addon?: Atlas;
};
type BrowserTerminal = {_addonManager?: {_addons?: readonly {instance: unknown}[]}};

const failureMessages: Record<FailureCode, string> = {
  'missing-webgl-addon': 'The WebGL terminal does not expose its atlas add-on',
  'missing-atlas-change-event': 'The WebGL atlas add-on does not expose onChangeTextureAtlas'
};

/** Example: catch error.code to distinguish a missing add-on from a missing change event. */
export class AtlasObserverError extends Error {
  constructor(readonly code: FailureCode) {
    super(failureMessages[code]);
    this.name = 'AtlasObserverError';
  }
}

function makeSubscriptionState(): SubscriptionState {
  const {term} = globalThis.__baudProbe;
  // SAFETY: The probe installs an xterm instance before this callback runs;
  // its add-on manager and candidate list are optional and checked below.
  return {
    events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false},
    subscriptions: [],
    failure: null,
    terminal: term as BrowserTerminal
  };
}

function findWebglAddon(state: SubscriptionState): FailureCode | null {
  // SAFETY: This adapter reads only the add-on manager's candidate list; event
  // members are checked before the candidate is retained or invoked.
  const addons = state.terminal._addonManager?._addons;
  if (!addons) {
    state.failure = 'missing-webgl-addon';
    return state.failure;
  }
  for (const {instance} of addons) {
    // SAFETY: xterm stores add-on objects here; only event members are read
    // before the candidate is used to subscribe.
    const addon = (instance ?? {}) as Atlas;
    const hasAtlasEvent = [
      addon.onChangeTextureAtlas,
      addon.onAddTextureAtlasCanvas,
      addon.onRemoveTextureAtlasCanvas
    ].some(Boolean);
    if (hasAtlasEvent) {
      state.addon = addon;
      break;
    }
  }
  if (!state.addon) state.failure = 'missing-webgl-addon';
  return state.failure;
}

function attachAtlasListeners(state: SubscriptionState): FailureCode | null {
  if (state.failure) return state.failure;
  const addon = state.addon;
  if (!addon) return null;
  const onChange = addon.onChangeTextureAtlas;
  if (!onChange) {
    state.failure = 'missing-atlas-change-event';
    return state.failure;
  }

  const onRemove = addon.onRemoveTextureAtlasCanvas;
  state.events.observable = true;
  state.events.tracksRemoval = Boolean(onRemove);
  state.subscriptions.push(
    onChange(() => {
      state.events.changed += 1;
    })
  );
  if (addon.onAddTextureAtlasCanvas) {
    state.subscriptions.push(
      addon.onAddTextureAtlasCanvas(() => {
        state.events.added += 1;
      })
    );
  }
  if (onRemove) {
    state.subscriptions.push(
      onRemove(() => {
        state.events.removed += 1;
      })
    );
  }
  return null;
}

function disposeSubscriptions(state: SubscriptionState) {
  for (const subscription of state.subscriptions) subscription.dispose();
}

/** Example: subscribeAtlasEvents(page, 'dom') returns zero counters without requiring WebGL. */
export async function subscribeAtlasEvents(page: Pick<Page, 'evaluateHandle'>, renderer: string) {
  const handle = await page.evaluateHandle(makeSubscriptionState);
  if (renderer === 'webgl') await handle.evaluate(findWebglAddon);
  const failure = await handle.evaluate(attachAtlasListeners);
  if (failure) {
    await handle.dispose();
    throw new AtlasObserverError(failure);
  }
  return handle;
}

export type AtlasObservation = Awaited<ReturnType<typeof subscribeAtlasEvents>>;

/** Example: readAtlasEventSnapshot(handle) returns counters without changing subscriptions. */
export function readAtlasEventSnapshot(handle: AtlasObservation) {
  return handle.evaluate(({events}) => ({...events}));
}

/** Example: stopObserving(handle) releases listeners and the browser-side object. */
export async function stopObserving(handle: AtlasObservation) {
  try {
    await handle.evaluate(disposeSubscriptions);
  } finally {
    await handle.dispose();
  }
}
