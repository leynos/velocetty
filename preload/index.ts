/** @file Sandboxed preload. Keep IPC objects and channel selection inside the isolated world. */
import {contextBridge, ipcRenderer, webFrame} from 'electron';
import type {RendererBridge} from '../shared/src/ipc/bridge';
import type {MainEvents, IpcCommands} from '../shared/src/types/common';

import {createPressRecorder} from './press';
const probe =
  process.env.RUN_E2E === '1' && process.isMainFrame
    ? createPressRecorder(() => ipcRenderer.sendSync('velocetty-e2e-press-complete'))
    : undefined;
if (probe) contextBridge.exposeInMainWorld('shortcutProbe', {begin: probe.begin, end: probe.end});

let channel: string | undefined;
const messages = new Set<(message: unknown) => void>();
const ready = new Set<(uid: string, profile: string) => void>();
let profileName = '';
ipcRenderer.once('init', (_event, uid: string, profile: string) => {
  channel = uid;
  profileName = profile;
  ipcRenderer.on(uid, (_event, message: unknown) => messages.forEach((fn) => fn(message)));
  ready.forEach((fn) => fn(uid, profile));
});

function observe(channel: string, fn: () => void) {
  const listener = () => fn();
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}
const command =
  (name: keyof IpcCommands) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(name, ...args);
const emit = (ev: keyof MainEvents) => (data?: unknown) => {
  if (!channel) throw new Error('Window is not ready');
  ipcRenderer.send(channel, {ev, data, ...probe?.tag(ev, data)});
};
const bridge: RendererBridge = {
  commands: {
    getLoadedPluginVersions: command('getLoadedPluginVersions'),
    getPaths: command('getPaths'),
    getBasePaths: command('getBasePaths'),
    getDeprecatedConfig: command('getDeprecatedConfig'),
    getDecoratedConfig: command('getDecoratedConfig'),
    getDecoratedKeymaps: command('getDecoratedKeymaps'),
    getRuntimePluginCommands: command('getRuntimePluginCommands'),
    'clipboard.readFileArguments': command('clipboard.readFileArguments'),
    'clipboard.readFilePaths': command('clipboard.readFilePaths'),
    'clipboard.readText': command('clipboard.readText'),
    'clipboard.writeText': command('clipboard.writeText'),
    'settings:getSnapshot': command('settings:getSnapshot'),
    'settings:setValue': command('settings:setValue'),
    'settings:resetValue': command('settings:resetValue')
  },
  events: {
    close: emit('close'),
    command: emit('command'),
    data: emit('data'),
    exit: emit('exit'),
    'info renderer': emit('info renderer'),
    init: emit('init'),
    maximize: emit('maximize'),
    minimize: emit('minimize'),
    new: emit('new'),
    'open context menu': emit('open context menu'),
    'open external': emit('open external'),
    'open hamburger menu': emit('open hamburger menu'),
    'quit and install': emit('quit and install'),
    resize: emit('resize'),
    'session output ack': emit('session output ack'),
    'session output restore': emit('session output restore'),
    unmaximize: emit('unmaximize')
  },
  platform: process.platform,
  debugOutput: process.env.VELOCETTY_OUTPUT_DEBUG === '1',
  readBootstrap: () => ipcRenderer.sendSync('window:bootstrap'),
  onReady(fn) {
    ready.add(fn);
    if (channel) fn(channel, profileName);
    return () => {
      ready.delete(fn);
    };
  },
  onMessage(fn) {
    messages.add(fn);
    return () => {
      messages.delete(fn);
    };
  },
  onConfig: (fn) => observe('config change', fn),
  onPlugins: (fn) => observe('plugins change', fn),
  zoomWindows: () => webFrame.setZoomFactor(1.2),
  readBell: () => ipcRenderer.invoke('window:bell'),
  describeOpenFile: (path) => ipcRenderer.invoke('window:openFile', path)
};
if (process.isMainFrame && process.sandboxed && process.contextIsolated)
  contextBridge.exposeInMainWorld('velocetty', bridge);
