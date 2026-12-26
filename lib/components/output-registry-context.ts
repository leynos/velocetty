/** @file Supplies renderer-owned output handles to terminal groups. */
import {createContext} from 'react';
import type {OutputVisibilityController} from '../utils/output-visibility-controller';
import type {OutputRegistry} from '../utils/output-registry';

export const OutputRegistryContext = createContext<{
  outputs: OutputRegistry;
  controller: OutputVisibilityController;
} | null>(null);
