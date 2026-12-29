/**
 * @file Own the lifetime of atlas counters and subscriptions for a single mounted pane.
 * atlas-trial.ts disposes the observation after atlas-queries.ts finishes reading it.
 */
import type {Page} from 'playwright';

type Subscribe = (fn: () => void) => {dispose: () => void};
type Atlas = {
  onRemoveTextureAtlasCanvas?: Subscribe;
  onChangeTextureAtlas?: Subscribe;
  onAddTextureAtlasCanvas?: Subscribe;
};

/** Example: observeAtlasEvents(page) attaches counters until the trial disposes the handle. */
export function observeAtlasEvents(page: Pick<Page, 'evaluateHandle'>) {
  return page.evaluateHandle(() => {
    const {term} = globalThis.__baudProbe;
    // SAFETY: Only inspect optional public atlas events on the fixture's mounted add-ons.
    const view = term as typeof term & {_addonManager: {_addons: {instance: Atlas}[]}};
    const addon: Atlas =
      view._addonManager._addons.map(({instance}) => instance).find((item) => item.onChangeTextureAtlas) ?? {};
    const events = {
      changed: 0,
      added: 0,
      removed: 0,
      tracksRemoval: Boolean(addon.onRemoveTextureAtlasCanvas),
      observable: Boolean(addon.onChangeTextureAtlas)
    };
    const subscriptions = [
      addon.onChangeTextureAtlas?.(() => {
        events.changed += 1;
      }),
      addon.onAddTextureAtlasCanvas?.(() => {
        events.added += 1;
      }),
      addon.onRemoveTextureAtlasCanvas?.(() => {
        events.removed += 1;
      })
    ];
    return {events, subscriptions};
  });
}

export type AtlasObservation = Awaited<ReturnType<typeof observeAtlasEvents>>;

/** Example: stopObserving(handle) releases listeners and the browser-side object. */
export async function stopObserving(handle: AtlasObservation) {
  try {
    await handle.evaluate(({subscriptions}) => {
      for (const subscription of subscriptions) subscription?.dispose();
    });
  } finally {
    await handle.dispose();
  }
}
