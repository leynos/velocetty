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

type FailureCode = 'missing-webgl-addon' | 'missing-atlas-change-event';
type SubscriptionState = {
  events: AtlasEventSnapshot;
  subscriptions: Dispose[];
  failure: FailureCode | null;
};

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

/** Example: subscribeAtlasEvents(page, 'dom') returns zero counters without requiring WebGL. */
export async function subscribeAtlasEvents(page: Pick<Page, 'evaluateHandle'>, renderer: string) {
  const handle = await page.evaluateHandle((actual): SubscriptionState => {
    const {term} = globalThis.__baudProbe;
    const empty: AtlasEventSnapshot = {
      changed: 0,
      added: 0,
      removed: 0,
      tracksRemoval: false,
      observable: false
    };
    type Candidate = typeof term & {
      _addonManager?: {_addons?: readonly {instance: unknown}[]};
    };
    function emptyState(): SubscriptionState {
      return {events: {...empty}, subscriptions: [], failure: null};
    }
    function failedState(failure: FailureCode): SubscriptionState {
      return {...emptyState(), failure};
    }
    function readWebglAtlasAddon(terminal: typeof term): Atlas | undefined {
      // SAFETY: The mounted terminal owns an xterm add-on manager; this adapter
      // isolates its private list and handles a missing manager or list below.
      const view = terminal as Candidate;
      return view._addonManager?._addons?.map(({instance}) => instance).find((instance) => hasAtlasEvents(instance));
    }
    function hasAtlasEvents(instance: unknown): instance is Atlas {
      if (!instance) return false;
      // SAFETY: xterm stores add-on objects here; only event members are read
      // before the candidate is used to subscribe.
      const candidate = instance as Atlas;
      return Boolean(
        candidate.onChangeTextureAtlas || candidate.onAddTextureAtlasCanvas || candidate.onRemoveTextureAtlasCanvas
      );
    }
    function subscribeToAtlasEvents(addon: Atlas): SubscriptionState {
      const onChange = addon.onChangeTextureAtlas;
      if (!onChange) return failedState('missing-atlas-change-event');

      const onRemove = addon.onRemoveTextureAtlasCanvas;
      const events = {changed: 0, added: 0, removed: 0, tracksRemoval: Boolean(onRemove), observable: true};
      const subscriptions = [
        onChange(() => {
          events.changed += 1;
        })
      ];
      if (addon.onAddTextureAtlasCanvas) {
        subscriptions.push(
          addon.onAddTextureAtlasCanvas(() => {
            events.added += 1;
          })
        );
      }
      if (onRemove) {
        subscriptions.push(
          onRemove(() => {
            events.removed += 1;
          })
        );
      }
      return {events, subscriptions, failure: null};
    }

    if (actual !== 'webgl') return emptyState();
    const addon = readWebglAtlasAddon(term);
    return addon ? subscribeToAtlasEvents(addon) : failedState('missing-webgl-addon');
  }, renderer);

  const failure = await handle.evaluate(({failure: observedFailure}) => observedFailure);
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
    await handle.evaluate(({subscriptions}) => {
      for (const subscription of subscriptions) subscription.dispose();
    });
  } finally {
    await handle.dispose();
  }
}
