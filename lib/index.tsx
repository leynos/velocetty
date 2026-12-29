/**
 * @file Renderer entry point.
 *
 * Mounts the Redux store and the application container, then starts the
 * renderer bootstrap with the action groups it dispatches. Start-up order is
 * load-config, then transport and plugin wiring, then first render. This
 * composition root supplies the platform to anchor binding and the link
 * command registrations to the dispatcher that consumes them.
 */
import './v8-snapshot-util';
import './tailwind.css';
import {webFrame} from 'electron';
import {asSessionId} from '@shared/types/common';
import {asCommandId} from '@shared/types/commands';

import {OutputRegistry} from './utils/output-registry';
import {OutputWriteDiagnostics} from './utils/output-write-diagnostics';
import {TerminalOutput} from './utils/terminal-output';
import {createTerminalOutputReporter} from './utils/output-reporter';
import {defaultRestoreScheduler} from './utils/terminal-output';
import {createDocumentVisibilitySource} from './utils/output-visibility';
import {createOutputVisibilityController} from './utils/output-visibility-controller';
import {
  RestoreDiagnostics,
  type OutputDiagnosticsEnvironment,
  type OutputDiagnosticsConfig
} from './utils/restore-diagnostics';
import {OutputRegistryContext} from './components/output-registry-context';
import Mousetrap from 'mousetrap';
import {createRoot} from 'react-dom/client';
import {Provider} from 'react-redux';

import {loadConfig, reloadConfig} from './actions/config';
import init from './actions/index';
import {addNotificationMessage} from './actions/notifications';
import * as sessionActions from './actions/sessions';
import * as termGroupActions from './actions/term-groups';
import * as uiActions from './actions/ui';
import * as updaterActions from './actions/updater';
import {startRendererApplication} from './bootstrap/renderer-bootstrap';
import {composeRendererDispatcher} from './command-dispatch/compose';
import {createLinkCommandHandlers, linkCommandDefinitions} from './commands/links';
import {rendererCommandRegistry} from './command-registry';
import {CommandDispatcherProvider} from './command-dispatch/inbound/command-dispatcher-provider';
import HyperContainer from './containers/hyper';
import rpc from './rpc';
import {transport} from './transport';
import {bindAnchorLinks} from './utils/anchor-link-activation';
import configureStore from './store/configure-store';
import * as settingsTabActions from './actions/tab-strip';
import * as config from './utils/config';
import {getBase64FileData} from './utils/file';
import * as plugins from './utils/plugins';

/**
 * The one Mousetrap instance for the document.
 *
 * Created on first use and reused: every call to `Mousetrap(document.body)`
 * returns a new instance, so handing a fresh one to each keymap reload would
 * leave the previous instance's handlers bound and fire every shortcut twice.
 */
let mousetrapInstance: ReturnType<typeof Mousetrap> | null = null;

const memoiseMousetrap = () => {
  if (!mousetrapInstance) {
    mousetrapInstance = Mousetrap(document.body);
    mousetrapInstance.stopCallback = () => {
      // All events should be intercepted even if focus is in an input/textarea
      return false;
    };
  }
  return mousetrapInstance;
};

const createOutputRegistry = (config: OutputDiagnosticsConfig) => {
  const diagnostics = new RestoreDiagnostics({
    config,
    now: () => performance.now(),
    warn: (event) => console.warn('[terminal-output]', event),
    debug: (event) => console.debug('[terminal-output]', event)
  });
  return new OutputRegistry(
    (uid) =>
      new TerminalOutput(defaultRestoreScheduler, {
        report: createTerminalOutputReporter((event) => diagnostics.recordRestore(uid, event))
      })
  );
};

const startRenderer = (environment: OutputDiagnosticsEnvironment, platform: NodeJS.Platform) => {
  const writeDiagnostics = new OutputWriteDiagnostics({
    now: () => performance.now(),
    warn: (event) => console.warn('[terminal-output]', event)
  });
  const outputs = createOutputRegistry({debugEnabled: environment.VELOCETTY_OUTPUT_DEBUG === '1'});
  const outputServices = {
    outputs,
    controller: createOutputVisibilityController({
      source: createDocumentVisibilitySource(document),
      requestRestore: (uid, token) => transport.emit('session output restore', {uid: asSessionId(uid), token})
    })
  };
  const mountElement = document.querySelector('#mount');
  if (!mountElement) {
    throw new Error('Expected renderer mount element with id "mount".');
  }

  startRendererApplication({
    outputs,
    actions: {
      addNotificationMessage,
      init,
      loadConfig,
      reloadConfig,
      sessionActions,
      settingsTabActions,
      termGroupActions,
      uiActions,
      updaterActions
    },
    config,
    configureStore: () =>
      configureStore({
        outputs,
        acknowledge: (uid, bytes) => transport.emit('session output ack', {uid: asSessionId(uid), bytes}),
        diagnostics: writeDiagnostics
      }),
    getBase64FileData,
    mountApp: (store) => {
      const handlers = createLinkCommandHandlers({
        open: (url) => transport.emit('open external', {url}),
        copy: (text) => transport.invoke('clipboard.writeText', text)
      });
      const commandRegistrations = linkCommandDefinitions.map((definition) => ({
        definition,
        handler: handlers.get(definition.id)
      }));
      // One dispatcher for the whole renderer: keybindings, UI controls, and
      // plugins all reach commands through this bundle.
      const bundle = composeRendererDispatcher({
        registry: rendererCommandRegistry,
        commandRegistrations,
        dispatch: store.dispatch,
        emitHostCommand: (id) => transport.emit('command', id),
        getMousetrap: memoiseMousetrap,
        settingsSurface: {
          isActive: () => store.getState().settingsTab.isActive === true,
          closeTab: () => {
            store.dispatch(settingsTabActions.closeSettingsTab());
          }
        }
      });

      const disposeLinks = bindAnchorLinks({
        document,
        isMac: platform === 'darwin',
        invoke: (command, source) =>
          bundle.dispatcher.invoke({id: asCommandId(command.id), args: command.args, source}, undefined, {
            triggerEvent: undefined
          }),
        subscribe: (handle) => {
          transport.on('invoke link command', handle);
          return () => transport.off('invoke link command', handle);
        },
        menu: (link, selection) => transport.emit('open context menu', {selection, link}),
        notify: () => store.dispatch(addNotificationMessage({text: 'Unable to complete link action'}))
      });

      const root = createRoot(mountElement);
      root.render(
        <Provider store={store}>
          <OutputRegistryContext.Provider value={outputServices}>
            <CommandDispatcherProvider bundle={bundle}>
              <HyperContainer />
            </CommandDispatcherProvider>
          </OutputRegistryContext.Provider>
        </Provider>
      );

      return {
        unmount: () => {
          disposeLinks();
          root.unmount();
        }
      };
    },
    platform,
    plugins,
    rpc,
    transport,
    webFrame,
    windowObject: globalThis
  });
};
startRenderer(process.env, process.platform);
