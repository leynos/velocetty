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

import {createWriteMiddleware} from './write-middleware';
import type {OutputRegistry} from '../utils/output-registry';
import {transport} from '../transport';
import {asSessionId} from '@shared/types/common';

const configureStoreForDevelopment = (outputs: OutputRegistry) => {
  const writeMiddleware = createWriteMiddleware(outputs, (uid, bytes) =>
    transport.emit('session output ack', {uid: asSessionId(uid), bytes})
  );
  const enhancer = composeWithDevTools(applyMiddleware(thunk, plugins.middleware, writeMiddleware, effects));

  return createStore(rootReducer, undefined, enhancer);
};

export default configureStoreForDevelopment;
