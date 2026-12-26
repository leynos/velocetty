/**
 * @file Keeps the dispatcher's keybindings in step with the mounted window.
 *
 * The reload runs when the bundle arrives and whenever the configuration
 * changes; the reset runs when the bundle is replaced or the window unmounts.
 * Both effects belong to one unit, so the container stays a rendering view.
 */
import {useEffect} from 'react';

import type {useDispatcherBundle} from '../command-dispatch/inbound/command-dispatcher-provider';

/** The bundle the provider exposes, or null outside it. */
type DispatcherBundle = ReturnType<typeof useDispatcherBundle>;

/**
 * Reloads the keymap on a bundle or configuration change, and resets it on
 * unmount.
 *
 * @param bundle - The dispatcher bundle from the provider.
 * @param lastConfigUpdate - The configuration revision the renderer last saw.
 */
export const useDispatcherKeybindings = (bundle: DispatcherBundle, lastConfigUpdate: number | null): void => {
  // A changed revision deliberately reloads bindings from the same bundle.
  // biome-ignore lint/correctness/useExhaustiveDependencies: lastConfigUpdate is the configuration reload trigger
  useEffect(() => {
    if (!bundle) {
      return;
    }
    void bundle.keybindings.reload();
  }, [bundle, lastConfigUpdate]);

  useEffect(() => {
    return () => {
      bundle?.keybindings.reset();
    };
  }, [bundle]);
};
