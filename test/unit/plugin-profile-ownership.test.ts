/** @file Exercise the decorated-config profile guard through real renderer IPC. */
import {afterAll, beforeAll, expect, mock, test} from 'bun:test';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';
import {createTestWriterRuntime} from '../testUtils/writer-runtime';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import type {IpcMain} from 'electron';
import {registerModuleMock} from '../testUtils/mock-module';
import {ownsRendererEvent, rendererEvent} from '../testUtils/renderer-event';

type Handler = Parameters<IpcMain['handle']>[1];
type PluginIpc = typeof import('../../app/plugins');

const decoratedProfiles: string[] = [];
const warnings: Array<[string, string, number?]> = [];
const profileBySender = new Map<Electron.WebContents, string>();
const windowLookups: Electron.WebContents[] = [];
let plugins: PluginIpc;

const configMock = {
  getKeymaps: () => ({}),
  getPlugins: () => ({plugins: [], localPlugins: []}),
  getConfig: () => ({autoUpdatePlugins: false}),
  subscribe: () => () => {},
  decorateProfileConfig: (profile: string, decorate: (config: {profile: string}) => {profile: string}) => {
    decoratedProfiles.push(profile);
    return decorate({profile});
  },
  htermConfigTranslate: <Config>(config: Config) => config
};

const electronMock = () => ({
  app: {getAppPath: () => process.cwd()},
  BrowserWindow: {
    fromWebContents: (sender: Electron.WebContents) => {
      windowLookups.push(sender);
      const profileName = profileBySender.get(sender);
      return profileName === undefined ? null : {profileName};
    }
  },
  dialog: {}
});

class ConfigStoreMock {
  get(key: string) {
    return key === 'hyper.plugins' ? JSON.stringify(configMock.getPlugins()) : undefined;
  }

  set() {}
}

beforeAll(async () => {
  const requireFromPlugins = createRequire(new URL('../../app/plugins.ts', import.meta.url));
  registerModuleMock('electron', electronMock);
  registerModuleMock(realpathSync(requireFromPlugins.resolve('electron')), electronMock);
  registerModuleMock('electron-store', () => ({default: ConfigStoreMock}));
  registerModuleMock('../../app/config', () => configMock);
  registerModuleMock('../../app/config/paths', () => ({
    plugs: {base: '/plugins', local: '/plugins-local'},
    cfgDir: '/config',
    cfgPath: '/config/config.json5',
    configInspection: {kind: 'found'},
    configTree: 'development',
    keybindingsFile: 'keybindings.json5',
    keybindingsPath: '/config/keybindings.json5',
    keybindingsSchemaFile: 'keybindings.schema.json',
    keybindingsSchemaPath: '/config/keybindings.schema.json',
    cfgFile: 'config.json5',
    defaultCfg: '/app/config-default.json',
    icon: '/app/static/icon96x96.png',
    defaultPlatformKeyPath: () => '/app/keymaps/linux.json',
    bun: 'bun',
    cliScriptPath: '/app/bin/hyper',
    cliLinkPath: '/usr/local/bin/hyper',
    homeDirectory: '/home/test',
    schemaFile: 'schema.json',
    schemaPath: '/app/config/schema.json',
    shadowedConfigPaths: [],
    velocettyDir: '/app'
  }));
  registerModuleMock('../../app/notify', () => ({default: () => {}}));
  registerModuleMock('../../app/renderer-warning', () => ({
    warnRenderer: (channel: string, category: string, senderId?: number) => {
      warnings.push(senderId === undefined ? [channel, category] : [channel, category, senderId]);
    }
  }));
  plugins = await import('../../app/plugins');
});

afterAll(() => mock.restore());

function resetObservations() {
  decoratedProfiles.length = 0;
  warnings.length = 0;
  windowLookups.length = 0;
}

function decoratedConfigHandler(ownsDocument: Parameters<PluginIpc['registerPluginIpcHandlers']>[1]): Handler {
  const handlers = new Map<string, Handler>();
  const ipc: Pick<IpcMain, 'handle'> = {
    handle: (channel, handler) => {
      handlers.set(channel, handler);
    }
  };
  plugins.registerPluginIpcHandlers(ipc, ownsDocument);
  const handler = handlers.get('getDecoratedConfig');
  if (!handler) throw new Error('Expected the decorated-config handler to be registered.');
  return handler;
}

function asInvokeEvent(event: Electron.IpcMainEvent): Electron.IpcMainInvokeEvent {
  // SAFETY: rendererEvent supplies the sender and frame fields read by this invoke handler.
  return event as Electron.IpcMainInvokeEvent;
}

test.serial('returns decorated configuration for the sender window profile', () => {
  resetObservations();
  const event = rendererEvent();
  profileBySender.set(event.sender, 'work');
  const handler = decoratedConfigHandler(ownsRendererEvent(event));

  expect(handler(asInvokeEvent(event), 'work')).toEqual({profile: 'work'});
  expect(decoratedProfiles).toEqual(['work']);
  expect(windowLookups).toEqual([event.sender]);
  expect(warnings).toEqual([]);
});

test.serial('rejects a profile mismatch before reading decorated configuration', () => {
  resetObservations();
  const event = rendererEvent();
  profileBySender.set(event.sender, 'work');
  const handler = decoratedConfigHandler(ownsRendererEvent(event));

  expect(() => handler(asInvokeEvent(event), 'other')).toThrow('Unexpected window profile');
  expect(decoratedProfiles).toEqual([]);
  expect(windowLookups).toEqual([event.sender]);
  expect(warnings).toEqual([['getDecoratedConfig', 'unknown-profile']]);
});

test.serial('refuses an unregistered document before looking up its window profile', () => {
  resetObservations();
  const registeredEvent = rendererEvent();
  const unregisteredEvent = rendererEvent();
  profileBySender.set(unregisteredEvent.sender, 'work');
  const handler = decoratedConfigHandler(ownsRendererEvent(registeredEvent));

  expect(() => handler(asInvokeEvent(unregisteredEvent), 'work')).toThrow('Unrecognized renderer');
  expect(decoratedProfiles).toEqual([]);
  expect(windowLookups).toEqual([]);
  expect(warnings).toEqual([['getDecoratedConfig', 'unregistered-document', 17]]);
});

test.serial('decorated reads leave persistence to the explicit startup call', () => {
  const configFilePath = '/config/config.json5';
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(
    configFilePath,
    JSON.stringify({
      config: {defaultProfile: 'default', profiles: [{name: 'default', config: {}}]},
      plugins: [],
      localPlugins: [],
      keymaps: {}
    })
  );
  plugins.configurePluginRuntime({configFilePath, fileSystem, writerRuntime: createTestWriterRuntime()});
  expect(plugins.getDecoratedConfig('work')).toHaveProperty('profile', 'work');
  plugins.getDecoratedKeymaps();
  plugins.getRuntimePluginCommands();
  expect(fileSystem.writes).toHaveLength(0);
  plugins.ensureRuntimeDefaultsPersisted();
  expect(fileSystem.writes).toHaveLength(1);
});
