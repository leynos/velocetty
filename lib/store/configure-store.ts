/** @file Selects the Redux store adapter with explicit renderer output dependencies. */
import type {OutputRegistry} from '../utils/output-registry';
import type {OutputWriteDiagnosticsPort} from '../utils/output-write-diagnostics';
import configureStoreForDevelopment from './configure-store.dev';
import configureStoreForProduction from './configure-store.prod';

const configureStore = (
  outputs: OutputRegistry,
  acknowledge: (uid: string, bytes: number) => void,
  diagnostics: OutputWriteDiagnosticsPort
) => {
  if (process.env.NODE_ENV === 'production') {
    return configureStoreForProduction(outputs, acknowledge, diagnostics);
  }

  return configureStoreForDevelopment(outputs, acknowledge, diagnostics);
};
export default configureStore;
