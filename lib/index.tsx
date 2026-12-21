/**
 * @file Renderer entry point.
 *
 * Mounts the Redux store and the application container, then starts the
 * renderer bootstrap with the action groups it dispatches. Start-up order is
 * load-config, then transport and plugin wiring, then first render.
 */
import './v8-snapshot-util';
import './tailwind.css';
import {webFrame} from 'electron';

import {OutputRegistry} from './utils/output-registry';
import {TerminalOutput} from './utils/terminal-output';
import {createTerminalOutputReporter} from './utils/output-reporter';
import {RESTORE_TIMEOUT_MS} from './utils/output-restore-barrier';
import {
  OutputDiagnostics,
  readOutputDiagnosticsConfig,
  type OutputDiagnosticsEnvironment,
  type OutputDiagnosticsConfig
} from '../app/runtime/output-diagnostics';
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
import {CommandDispatcherProvider} from './command-dispatch/inbound/command-dispatcher-provider';
import HyperContainer from './containers/hyper';
import rpc from './rpc';
import {transport} from './transport';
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
  const diagnostics = new OutputDiagnostics({
    config,
    now: () => performance.now(),
    info: (event) => console.info('[terminal-output]', event),
    warn: (event) => console.warn('[terminal-output]', event),
    debug: (event) => console.debug('[terminal-output]', event)
  });
  return new OutputRegistry(
    (uid) =>
      new TerminalOutput(
        (callback) => {
          const timer = setTimeout(callback, RESTORE_TIMEOUT_MS);
          return () => clearTimeout(timer);
        },
        {report: createTerminalOutputReporter((event) => diagnostics.recordRestore(uid, event))}
      )
  );
};

const startRenderer = (environment: OutputDiagnosticsEnvironment) => {
  const outputs = createOutputRegistry(readOutputDiagnosticsConfig(environment));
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
    configureStore: () => configureStore(outputs),
    getBase64FileData,
    mountApp: (store) => {
      // One dispatcher for the whole renderer: keybindings, UI controls, and
      // plugins all reach commands through this bundle.
      const bundle = composeRendererDispatcher({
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

      const root = createRoot(mountElement);
      root.render(
        <Provider store={store}>
          <OutputRegistryContext.Provider value={outputs}>
            <CommandDispatcherProvider bundle={bundle}>
              <HyperContainer />
            </CommandDispatcherProvider>
          </OutputRegistryContext.Provider>
        </Provider>
      );

      return root;
    },
    platform: process.platform,
    plugins,
    rpc,
    transport,
    webFrame,
    windowObject: globalThis
  });
};
startRenderer(process.env);
