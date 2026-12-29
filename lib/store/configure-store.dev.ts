/**
 * @file Configures and exports the Redux store for development builds.
 *
 * Responsibilities:
 * - Create the store with `createStore`.
 * - Compose middleware via `applyMiddleware` and `composeWithDevTools`.
 *
 * Usage:
 * - Use in development runtime paths where Redux DevTools integration is
 *   required.
 */
import {composeWithDevTools} from '@redux-devtools/extension';
import {legacy_createStore as createStore, applyMiddleware} from 'redux';
import {thunk} from 'redux-thunk';

import rootReducer from '../reducers/index';
import effects from '../utils/effects';
import * as plugins from '../utils/plugins';

import {includeDevToolsAction} from './devtools-actions';
import {trackPluginOutputGroups} from './plugin-output-metadata';
import {createWriteMiddleware, type OutputWiring} from './write-middleware';

const configureStoreForDevelopment = (wiring: OutputWiring) => {
  const writeMiddleware = createWriteMiddleware(wiring);
  const enhancer = composeWithDevTools({predicate: includeDevToolsAction})(
    applyMiddleware(thunk, trackPluginOutputGroups(plugins.middleware, wiring), writeMiddleware, effects)
  );

  return createStore(rootReducer, undefined, enhancer);
};

export default configureStoreForDevelopment;
