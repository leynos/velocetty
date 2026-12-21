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

import {createWriteMiddleware} from './write-middleware';
import type {OutputRegistry} from '../utils/output-registry';
import {transport} from '../transport';
import {asSessionId} from '@shared/types/common';

const configureStoreForProd = (outputs: OutputRegistry) => {
  const writeMiddleware = createWriteMiddleware(outputs, (uid, bytes) =>
    transport.emit('session output ack', {uid: asSessionId(uid), bytes})
  );
  return createStore(rootReducer, undefined, applyMiddleware(thunk, plugins.middleware, writeMiddleware, effects));
};

export default configureStoreForProd;
