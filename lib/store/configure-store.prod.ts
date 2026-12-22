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

import {withOutputMetadata} from './plugin-output-metadata';
import {createWriteMiddleware} from './write-middleware';
import type {OutputRegistry} from '../utils/output-registry';
import type {OutputWriteDiagnosticsPort} from '../utils/output-write-diagnostics';

const configureStoreForProd = (
  outputs: OutputRegistry,
  acknowledge: (uid: string, bytes: number) => void,
  diagnostics: OutputWriteDiagnosticsPort
) => {
  const writeMiddleware = createWriteMiddleware(outputs, acknowledge, diagnostics);
  return createStore(
    rootReducer,
    undefined,
    applyMiddleware(thunk, withOutputMetadata(plugins.middleware), writeMiddleware, effects)
  );
};

export default configureStoreForProd;
