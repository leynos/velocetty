/** @file Exercises the command binding installed by the real newWindow path. */
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {expect, mock, test} from 'bun:test';

import type {BrowserWindow} from 'electron';
import type {configOptions} from '@shared/types/config';
import type {BackpressureDiagnosticsPort} from '../../app/runtime/output-diagnostics';
import {registerModuleMock} from '../testUtils/mock-module';

const childMode = process.env.VELOCETTY_WINDOW_COMMAND_WIRING_CHILD === '1';
const appFile = (fileName: string) => fileURLToPath(new URL(`../../app/${fileName}`, import.meta.url));

/** Casts the minimal fixture shapes passed to Electron-facing entry points. */
const asBrowserWindow = <TDouble>(windowDouble: TDouble): BrowserWindow => {
  // SAFETY: the production route touches the fixture's methods installed by this test only.
  return windowDouble as BrowserWindow;
};

const asConfigOptions = <TDouble>(config: TDouble): configOptions => {
  // SAFETY: newWindow reads only the background colour before any renderer event is fired.
  return config as configOptions;
};

const asDiagnostics = <TDouble>(diagnostics: TDouble): BackpressureDiagnosticsPort => {
  // SAFETY: the output-router double never calls diagnostic methods in this test.
  return diagnostics as BackpressureDiagnosticsPort;
};

if (childMode) {
  const appRequire = createRequire(appFile('ui/window.ts'));
  const registerAppDependency = <Exports>(name: string, factory: () => Exports) => {
    registerModuleMock(name, factory);
    registerModuleMock(appRequire.resolve(name), factory);
  };

  const commandHandlers = new Map<string, (command: string) => void>();
  let focused: BrowserWindow | null = null;
  type RpcFixture = {
    readonly emitted: Array<{channel: string; payload: unknown[]}>;
    readonly on: (event: string, handler: (command: string) => void) => void;
    readonly emit: (event: string, ...payload: unknown[]) => boolean;
    readonly destroy: () => void;
    readonly win: FakeBrowserWindow;
  };
  const rpcInstances: RpcFixture[] = [];

  function createRpc(window: FakeBrowserWindow): RpcFixture {
    const emitted: Array<{channel: string; payload: unknown[]}> = [];
    const rpc = {
      emitted,
      on: (event: string, handler: (command: string) => void) => commandHandlers.set(event, handler),
      emit: (channel: string, ...payload: unknown[]) => {
        emitted.push({channel, payload});
        return true;
      },
      destroy: () => {},
      win: window
    };
    rpcInstances.push(rpc);
    return rpc;
  }

  class FakeBrowserWindow {
    static getFocusedWindow = () => focused;
    readonly webContents = {
      on: mock((_event: string, _listener: (..._args: unknown[]) => void) => {}),
      send: mock((_channel: string, ..._payload: unknown[]) => {}),
      setWindowOpenHandler: mock((_handler: (details: {url: string}) => {action: string}) => {})
    };
    readonly on = (_event: string, _listener: (..._args: unknown[]) => void) => this;
    readonly isDestroyed = () => false;
    profileName = 'default';
    rpc: RpcFixture | undefined;

    setBackgroundColor(_colour: string) {}
  }

  const plugins = {
    decorateWindowClass: mock((_options: {uid?: string}) => {}),
    getDecoratedBrowserOptions: mock((options: unknown) => options),
    onWindowClass: mock((_window: FakeBrowserWindow) => {}),
    onWindow: mock((_window: FakeBrowserWindow) => {}),
    subscribe: mock((_listener: (..._args: unknown[]) => void) => () => {})
  };
  const app = {
    plugins,
    config: {
      subscribe: mock((_listener: (..._args: unknown[]) => void) => () => {}),
      winRecord: mock((_window: FakeBrowserWindow) => {})
    }
  };

  registerAppDependency('electron', () => ({
    app,
    BrowserWindow: FakeBrowserWindow,
    Menu: {buildFromTemplate: () => ({popup: () => {}}), getApplicationMenu: () => null},
    shell: {openExternal: () => Promise.resolve('')}
  }));
  registerAppDependency('@electron/remote/main', () => ({enable: mock((_contents: unknown) => {})}));
  registerAppDependency('electron-is-dev', () => ({default: false}));
  registerAppDependency('native-process-working-directory', () => ({getWorkingDirectoryFromPID: () => null}));
  registerAppDependency('uuid', () => ({v4: () => 'window-test-uid'}));

  registerModuleMock(appFile('config.ts'), () => ({getDefaultProfile: () => 'default'}));
  registerModuleMock(appFile('config/paths.ts'), () => ({icon: 'fixture-icon', homeDirectory: '/home/fixture'}));
  registerModuleMock(appFile('notifications.ts'), () => ({default: mock((_window: unknown) => {})}));
  registerModuleMock(appFile('notify.ts'), () => ({default: mock((_title: string, _message: string) => {})}));
  registerModuleMock(appFile('plugins.ts'), () => ({
    decorateSessionClass: (Session: new (..._args: never[]) => object) => Session,
    decorateSessionOptions: (options: unknown) => options
  }));
  registerModuleMock(appFile('rpc.ts'), () => ({default: (window: FakeBrowserWindow) => createRpc(window)}));
  registerModuleMock(appFile('session.ts'), () => ({default: class FakeSession {}}));
  registerModuleMock(appFile('session-output-router.ts'), () => ({
    SessionOutputRouter: class FakeOutputRouter {
      register(_rpc: unknown) {}
      attach(_uid: string, _session: unknown) {}
      closeAll() {}
    }
  }));
  registerModuleMock(appFile('updater.ts'), () => ({default: mock((_window: unknown) => {})}));
  registerModuleMock(appFile('utils/clock.ts'), () => ({clock: {now: () => 1}}));
  registerModuleMock(appFile('utils/renderer-utils.ts'), () => ({
    recordInputSendToWriteLatency: () => {},
    setRendererType: () => {},
    unsetRendererType: () => {}
  }));
  registerModuleMock(appFile('utils/session-working-directory.ts'), () => ({
    launchWorkingDirectory: () => '/home/fixture',
    preservedWorkingDirectory: () => '/home/fixture'
  }));
  registerModuleMock(appFile('utils/to-electron-background-colour.ts'), () => ({default: (colour: string) => colour}));
  registerModuleMock(appFile('ui/contextmenu.ts'), () => ({default: () => []}));

  test('newWindow routes editor results to its RPC and ordinary commands to focus', async () => {
    const {createCommandTable, createReloadableDispatcher} = await import('../../app/commands');
    const {newWindow} = await import('../../app/ui/window');
    const openConfig = mock(async () => true);
    const table = createCommandTable({
      addSystemContextMenu: () => {},
      getGoldenPathMessage: () => 'unused',
      installCLI: () => {},
      isHamburgerMenuEnabled: () => false,
      markerSink: () => {},
      openConfig,
      openSettingsWindow: () => {},
      openWindow: () => {},
      popupApplicationMenu: () => {},
      profileNames: ['default'],
      removeSystemContextMenu: () => {},
      updatePlugins: () => {}
    });
    const dispatcher = createReloadableDispatcher(table);
    const config = asConfigOptions({backgroundColor: '#000'});
    const diagnostics = asDiagnostics({recordBackpressure: () => {}});
    const initialFocus = new FakeBrowserWindow();
    initialFocus.rpc = createRpc(initialFocus);
    focused = asBrowserWindow(initialFocus);
    const requester = newWindow(
      {},
      config,
      dispatcher.dispatch,
      () => {},
      {diagnostics},
      () => {},
      'default'
    );
    expect(requester.profileName).toBe('default');
    const currentFocus = new FakeBrowserWindow();
    const focusedRpc = createRpc(currentFocus);
    currentFocus.rpc = focusedRpc;
    focused = asBrowserWindow(currentFocus);
    // SAFETY: the initial focus RPC precedes newWindow's requester RPC in this probe.
    const requesterRpc = rpcInstances[1];
    const command = commandHandlers.get('command');
    if (!command) throw new Error('newWindow did not bind its RPC command handler');

    command('window:openConfigFile');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requesterRpc.emitted).toEqual([{channel: 'config editor result', payload: [{opened: true}]}]);
    expect(focusedRpc.emitted).toEqual([]);

    command('pane:splitRight');
    expect(focusedRpc.emitted).toEqual([{channel: 'split request vertical', payload: [{}]}]);
    expect(requesterRpc.emitted).toHaveLength(1);
    expect(openConfig).toHaveBeenCalledTimes(1);
  });
} else {
  test('the production window-wiring probe passes in an isolated module environment', () => {
    const child = spawnSync(process.execPath, ['test', '--isolate', fileURLToPath(import.meta.url)], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {...process.env, VELOCETTY_WINDOW_COMMAND_WIRING_CHILD: '1'},
      timeout: 15_000
    });

    if (child.error) throw child.error;
    const output = `${child.stdout}\n${child.stderr}`;
    expect(child.status, output).toBe(0);
    expect(output).toContain('1 pass');
    expect(output).toContain('0 fail');
  });
}
