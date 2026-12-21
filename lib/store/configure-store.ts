/** @file Selects the Redux store adapter with explicit renderer output dependencies. */
import type {OutputRegistry} from '../utils/output-registry';
import configureStoreForDevelopment from './configure-store.dev';
import configureStoreForProduction from './configure-store.prod';

const configureStore = (outputs: OutputRegistry, acknowledge: (uid: string, bytes: number) => void) => {
  if (process.env.NODE_ENV === 'production') {
    return configureStoreForProduction(outputs, acknowledge);
  }

  return configureStoreForDevelopment(outputs, acknowledge);
};
export default configureStore;
