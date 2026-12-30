/** @file Give the default Windows Paste shortcut one owner per window. */
import type {Input, MenuItemConstructorOptions} from 'electron';

const controlKeys = new Set(['ctrl', 'control', 'cmdorctrl', 'commandorcontrol']);

function isStandardPaste(accelerator?: string | null) {
  const parts = accelerator
    ?.toLowerCase()
    .split('+')
    .map((part) => part.trim());
  if (parts?.length !== 3 || !parts.includes('v')) return false;
  return parts.includes('shift') && parts.some((part) => controlKeys.has(part));
}
export const pasteItemId = 'velocetty-edit-paste';

/**
 * Preserve the displayed shortcut while the window handles Windows paste.
 *
 * @example
 * pasteMenuItem('ctrl+shift+v', 'win32').registerAccelerator; // false
 */
export const pasteMenuItem = (
  accelerator: string | undefined,
  platform: NodeJS.Platform = process.platform
): MenuItemConstructorOptions => ({
  id: pasteItemId,
  role: 'paste',
  accelerator,
  registerAccelerator: platform !== 'win32' || !isStandardPaste(accelerator)
});

type Shortcut = Pick<Input, 'type' | 'key' | 'control' | 'shift' | 'alt' | 'meta' | 'isComposing' | 'isAutoRepeat'>;
type PasteItem = Pick<MenuItemConstructorOptions, 'enabled' | 'registerAccelerator'> & {accelerator?: string | null};

const isPasteKey = (input: Shortcut) =>
  input.type === 'keyDown' &&
  input.key.toLowerCase() === 'v' &&
  input.control &&
  input.shift &&
  !input.alt &&
  !input.meta &&
  !input.isComposing;

/**
 * Cancel both dispatch paths synchronously before pasting into the focused
 * control. Look up the live menu so a keymap reload takes effect immediately.
 *
 * @example
 * contents.on('before-input-event', windowsPasteHandler(getItem, () => contents.paste()));
 */
export const windowsPasteHandler =
  (getItem: () => PasteItem | undefined | null, paste: () => void) =>
  (event: {preventDefault(): void}, input: Shortcut) => {
    if (!isPasteKey(input)) return;
    const item = getItem();
    if (!item?.enabled || item.registerAccelerator !== false) return;
    if (!isStandardPaste(item.accelerator)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) paste();
  };
