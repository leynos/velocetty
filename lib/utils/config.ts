/** @file Exposes renderer access to decorated config and config-change events. */
// TODO: Should be updates to new async API https://medium.com/@nornagon/electrons-remote-module-considered-harmful-70d69500f31

import {subscribeToConfig} from './config-subscription';
import {ipcRenderer} from './ipc';
import {deliverProfile, getElectronRemoteApi, loadRemotePluginsModule} from './remote-plugins';

let plugins: ReturnType<typeof loadRemotePluginsModule> | undefined;
const getPlugins = () => {
  plugins ??= loadRemotePluginsModule();
  return plugins;
};

const getProfileName = () => getElectronRemoteApi().getCurrentWindow().profileName;

Object.defineProperty(globalThis, 'profileName', {
  get: getProfileName,
  set() {
    throw new Error('profileName is readonly');
  }
});

export function getConfig() {
  return getPlugins().getDecoratedConfig(globalThis.profileName);
}

/** Example: deliverRendererConfig() reports CSS from the config the renderer receives. */
export function deliverRendererConfig() {
  const remote = getElectronRemoteApi();
  return deliverProfile(remote, remote.getCurrentWindow().profileName);
}

export function subscribe(fn: Parameters<typeof subscribeToConfig>[1]) {
  return subscribeToConfig(ipcRenderer, fn);
}
