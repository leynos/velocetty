/**
 * @file Configures and exports the Redux store for development builds.
 *
 * Responsibilities:
 * - Create the store with `createStore`.
 * - Compose middleware via `applyMiddleware` and `devToolsEnhancer`.
 *
 * Usage:
 * - Use in development runtime paths where Redux DevTools integration is
 *   required.
 */
import {devToolsEnhancer} from '@redux-devtools/extension';
import {legacy_createStore as createStore, applyMiddleware} from 'redux';
import {thunk} from 'redux-thunk';

import rootReducer from '../reducers/index';
import effects from '../utils/effects';
import * as plugins from '../utils/plugins';

import {includeDevToolsAction, stripOutputForHistory} from './devtools-actions';
import {trackPluginOutputGroups} from './plugin-output-metadata';
import {createWriteMiddleware, type OutputWiring} from './write-middleware';

const configureStoreForDevelopment = (wiring: OutputWiring, instrument = devToolsEnhancer) => {
  const writeMiddleware = createWriteMiddleware(wiring);
  const middleware = applyMiddleware(
    thunk,
    trackPluginOutputGroups(plugins.middleware, wiring),
    writeMiddleware,
    effects,
    stripOutputForHistory
  );
  const enhancer: typeof middleware = (next) => middleware(instrument({predicate: includeDevToolsAction})(next));

  return createStore(rootReducer, undefined, enhancer);
};

export default configureStoreForDevelopment;
