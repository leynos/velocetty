/** @file Selects the Redux store adapter with explicit renderer output dependencies. */
import type {OutputRegistry} from '../utils/output-registry';
import configureStoreForDevelopment from './configure-store.dev';
import configureStoreForProduction from './configure-store.prod';

const configureStore = (outputs: OutputRegistry) => {
  if (process.env.NODE_ENV === 'production') {
    return configureStoreForProduction(outputs);
  }

  return configureStoreForDevelopment(outputs);
};
export default configureStore;
