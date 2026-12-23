/**
 * @file Configures and exports the Redux store for production builds.
 *
 * Responsibilities:
 * - Create the store with `createStore` and `applyMiddleware`.
 * - Include thunk support through `thunk` and `ThunkMiddleware`.
 *
 * Usage:
 * - Use in production runtime paths where Redux DevTools are not required.
 */
import {legacy_createStore as createStore, applyMiddleware} from 'redux';
import {thunk} from 'redux-thunk';

import rootReducer from '../reducers/index';
import effects from '../utils/effects';
import * as plugins from '../utils/plugins';

import {trackPluginOutputGroups} from './plugin-output-metadata';
import {createWriteMiddleware, type OutputWiring} from './write-middleware';

const configureStoreForProd = (wiring: OutputWiring) => {
  const writeMiddleware = createWriteMiddleware(wiring);
  return createStore(
    rootReducer,
    undefined,
    applyMiddleware(thunk, trackPluginOutputGroups(plugins.middleware, wiring.outputs), writeMiddleware, effects)
  );
};

export default configureStoreForProd;
