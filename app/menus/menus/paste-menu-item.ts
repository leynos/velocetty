/** @file Defines the Edit menu Paste action for standard and remapped shortcuts. */
import type {MenuItemConstructorOptions} from 'electron';

/**
 * Keeps the Edit menu action while avoiding a second Windows shortcut.
 *
 * Chromium handles Ctrl+Shift+V in the focused terminal. Remapped keys
 * still need Electron system registration.
 *
 * @example
 * pasteMenuItem('ctrl+shift+v', 'win32').registerAccelerator; // false
 */
export const pasteMenuItem = (
  accelerator: string | undefined,
  platform: NodeJS.Platform = process.platform
): MenuItemConstructorOptions => ({
  role: 'paste',
  accelerator,
  registerAccelerator: platform !== 'win32' || accelerator?.toLowerCase() !== 'ctrl+shift+v'
});
