/** @file Attach host metadata to configuration changes before entering the reducer. */
import {hasBridge, platform, readWindowOrThrow} from '../transport/window-bridge';
import type {configOptions} from '@shared/types/config';
import {CONFIG_LOAD, CONFIG_RELOAD} from '@shared/constants/config';
import type {HyperActions} from '../../typings/hyper';

function windowsMetadata() {
  if (!hasBridge() || platform() !== 'win32') return {};
  return {windowsBuild: Number(readWindowOrThrow().release.split('.').at(-1))};
}

export function loadConfig(config: configOptions): HyperActions {
  return {
    ...windowsMetadata(),
    type: CONFIG_LOAD,
    config
  };
}

export function reloadConfig(config: configOptions): HyperActions {
  const now = Date.now();
  return {
    ...windowsMetadata(),
    type: CONFIG_RELOAD,
    config,
    now
  };
}
