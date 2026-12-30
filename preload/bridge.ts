/** @file Build the named renderer bridge shared by production and E2E preloads. */
import {windowChannels} from '../shared/src/ipc/window-channels';
import {ipcRenderer, webFrame} from 'electron';
import type {RendererBridge} from '../shared/src/ipc/bridge';
import type {MainEvents, IpcCommands} from '../shared/src/types/common';
import {validEvent} from '../shared/src/ipc/events';

type EventMetadata = Readonly<{pressToken?: string | null}>;
export type EventTagger = (event: keyof MainEvents, data: unknown) => EventMetadata;

const noEventTags: EventTagger = () => ({});

function observe(eventChannel: string, fn: () => void) {
  const listener = () => fn();
  ipcRenderer.on(eventChannel, listener);
  return () => {
    ipcRenderer.removeListener(eventChannel, listener);
  };
}

const command =
  (name: keyof IpcCommands) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(name, ...args);

const createCommands = (): RendererBridge['commands'] => ({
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
});

const createEvents = (tagEvent: EventTagger) => {
  let channel: string | undefined;
  const emit = (event: keyof MainEvents) => (data?: unknown) => {
    if (!channel) throw new Error('Window is not ready');
    if (!validEvent(event, data)) throw new Error('Invalid renderer event');
    ipcRenderer.send(channel, {ev: event, data, ...tagEvent(event, data)});
  };

  const events: RendererBridge['events'] = {
    close: emit('close'),
    command: emit('command'),
    data: emit('data'),
    exit: emit('exit'),
    'info renderer': emit('info renderer'),
    init: emit('init'),
    maximize: emit('maximize'),
    minimize: emit('minimize'),
    'ensure session': emit('ensure session'),
    new: emit('new'),
    'open context menu': emit('open context menu'),
    'open external': emit('open external'),
    'open hamburger menu': emit('open hamburger menu'),
    'quit and install': emit('quit and install'),
    resize: emit('resize'),
    'session output ack': emit('session output ack'),
    'session output restore': emit('session output restore'),
    unmaximize: emit('unmaximize')
  };
  return {
    events,
    setChannel: (nextChannel: string) => {
      channel = nextChannel;
    }
  };
};

/** Creates the named bridge, with an optional tag port used only by the E2E preload. */
export function createRendererBridge(tagEvent: EventTagger = noEventTags): RendererBridge {
  const eventPort = createEvents(tagEvent);
  let channel: string | undefined;
  const messages = new Set<(message: unknown) => void>();
  const ready = new Set<(uid: string, profile: string) => void>();
  let profileName = '';
  ipcRenderer.once('init', (_event, uid: string, profile: string) => {
    channel = uid;
    eventPort.setChannel(uid);
    profileName = profile;
    ipcRenderer.on(uid, (_event, message: unknown) => messages.forEach((fn) => fn(message)));
    ready.forEach((fn) => fn(uid, profile));
  });

  return {
    commands: createCommands(),
    events: eventPort.events,
    platform: process.platform,
    debugOutput: process.env.VELOCETTY_OUTPUT_DEBUG === '1',
    readBootstrap: () => ipcRenderer.sendSync(windowChannels.bootstrap),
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
    readBell: () => ipcRenderer.invoke(windowChannels.bell),
    inspectOpenPath: (filePath) => ipcRenderer.invoke(windowChannels.inspectOpenPath, filePath),
    openPermittedPath: (filePath) => ipcRenderer.invoke(windowChannels.openPermittedPath, filePath)
  };
}
