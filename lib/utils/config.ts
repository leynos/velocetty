/** @file Read only the configuration of the calling application window. */
import type {configOptions} from '@shared/types/config';
import {readWindowOrThrow} from '../transport/window-bridge';

/** Example: getConfig().fontSize reads the profile. Throws on an invalid bootstrap response. */
export function getConfig(): configOptions {
  return structuredClone(readWindowOrThrow().config);
}

// Browser decorators have always read this window-scoped value synchronously.
Object.defineProperty(globalThis, 'profileName', {
  configurable: true,
  get: () => readWindowOrThrow().name
});

export {subscribeWindowChanges as subscribe} from '../transport/window-bridge';
