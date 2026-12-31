/** @file Share per-renderer OSC 52 services with terminal pane components.
 * lib/index.tsx provides RendererClipboardServices via ClipboardServicesContext.
 * term-group.tsx passes these services to term.tsx.
 */
import {createContext} from 'react';

import type {ClipboardConsentLimiter} from '../utils/osc52';
import type {ClipboardDiagnostic} from '../utils/osc52-diagnostics';

/** Window-wide clipboard services consumed by each mounted terminal pane. */
export type RendererClipboardServices = Readonly<{
  limiter: ClipboardConsentLimiter;
  report: (reason: ClipboardDiagnostic) => void;
}>;

export const ClipboardServicesContext = createContext<RendererClipboardServices | null>(null);
