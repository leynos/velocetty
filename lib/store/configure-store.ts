/** @file Selects the Redux store adapter with explicit renderer output dependencies. */
import type {OutputWiring} from './write-middleware';
import configureStoreForDevelopment from './configure-store.dev';
import configureStoreForProduction from './configure-store.prod';

const configureStore = (wiring: OutputWiring) => {
  if (process.env.NODE_ENV === 'production') {
    return configureStoreForProduction(wiring);
  }

  return configureStoreForDevelopment(wiring);
};
export default configureStore;
