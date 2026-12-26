/** @file Read only the configuration of the calling application window. */
import type {configOptions} from '@shared/types/config';
import {bridge, readWindow} from '../transport/window-bridge';

Object.defineProperty(globalThis, 'profileName', {get: () => readWindow().name});

/** Example: getConfig().fontSize resolves the current profile. */
export function getConfig() {
  // SAFETY: The decorated config schema preserves extension fields on validated core options.
  return readWindow().config as configOptions;
}

/** Example: invoke the returned function to detach both subscriptions. */
export function subscribe(fn: () => void) {
  const api = bridge();
  const config = api.onConfig(fn);
  const plugins = api.onPlugins(fn);
  return () => {
    config();
    plugins();
  };
}
