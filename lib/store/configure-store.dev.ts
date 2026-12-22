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

import {withOutputMetadata} from './plugin-output-metadata';
import {createWriteMiddleware} from './write-middleware';
import type {OutputRegistry} from '../utils/output-registry';
import type {OutputWriteDiagnosticsPort} from '../utils/output-write-diagnostics';

const configureStoreForDevelopment = (
  outputs: OutputRegistry,
  acknowledge: (uid: string, bytes: number) => void,
  diagnostics: OutputWriteDiagnosticsPort
) => {
  const writeMiddleware = createWriteMiddleware(outputs, acknowledge, diagnostics);
  const enhancer = composeWithDevTools(
    applyMiddleware(thunk, withOutputMetadata(plugins.middleware), writeMiddleware, effects)
  );

  return createStore(rootReducer, undefined, enhancer);
};

export default configureStoreForDevelopment;
