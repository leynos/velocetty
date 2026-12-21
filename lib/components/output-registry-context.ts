/** @file Supplies renderer-owned output handles to terminal groups. */
import {createContext} from 'react';
import type {OutputVisibilitySource} from '../utils/output-visibility';
import type {OutputRegistry} from '../utils/output-registry';

export const OutputRegistryContext = createContext<{
  outputs: OutputRegistry;
  visibility: OutputVisibilitySource;
  requestRestore: (uid: string, token: number) => void;
} | null>(null);
