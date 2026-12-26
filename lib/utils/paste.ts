/** @file Selects platforms with native clipboard file lists. */

/**
 * Platforms whose clipboard exposes copied files as a native file list that
 * the renderer cannot read directly, so paste must be resolved in the main
 * process. Linux already pastes the file paths as plain text.
 */
const FILE_LIST_PLATFORMS = new Set(['darwin', 'win32']);

/** Whether a paste event should be intercepted to resolve a copied file list. */
export const shouldInterceptFilePaste = (platform: string = hostPlatform): boolean => FILE_LIST_PLATFORMS.has(platform);

import {platform as hostPlatform} from '../transport/window-bridge';
