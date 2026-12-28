/** @file Read only the configuration of the calling application window. */
import type {configOptions} from '@shared/types/config';
import {readWindowOrThrow} from '../transport/window-bridge';

/** Example: getConfig().fontSize reads the profile. Throws on an invalid bootstrap response. */
export function getConfig(): configOptions {
  return readWindowOrThrow().config;
}

export {subscribeWindowChanges as subscribe} from '../transport/window-bridge';
