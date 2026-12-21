/** @file Supplies renderer-owned output handles to terminal groups. */
import {createContext} from 'react';
import type {OutputRegistry} from '../utils/output-registry';

export const OutputRegistryContext = createContext<OutputRegistry | null>(null);
