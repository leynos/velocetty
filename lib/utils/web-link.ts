/** @file Shared activation policy for plain terminal URLs and OSC 8 hyperlinks.
 * Share activation rules between lib/components/term.tsx and the renderer
 * anchor adapter in anchor-link-activation.ts.
 */
import {validWebUrl} from '@shared/types/links';
import {isFunction} from '@shared/types/guards';
type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta' | '';
type ModifierSource = Modifier | (() => Modifier);

/**
 * A macOS Control-click opens a context menu, even though its button is zero.
 * @example `isPrimaryLinkActivation({button: 0, ctrlKey: true}, true)` is false.
 */
export const isPrimaryLinkActivation = (event: Pick<MouseEvent, 'button' | 'ctrlKey'>, isMac: boolean): boolean =>
  event.button === 0 && !(isMac && event.ctrlKey);

type PointerOwner = Pick<import('xterm').Terminal, 'modes' | 'hasSelection'>;

const terminalOwnsPointer = (terminal?: PointerOwner): boolean => {
  if (!terminal) return false;
  if (terminal.modes.mouseTrackingMode !== 'none') return true;
  // xterm can activate a link when a drag ends over its starting URL.
  return terminal.hasSelection();
};

/** Example: createWebLinkHandler(() => 'ctrl', open, false) requires Ctrl for either link type. */
export const createWebLinkHandler =
  (key: ModifierSource, open: (url: string) => Promise<void>, isMac: boolean, terminal?: PointerOwner) =>
  (event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, uri: string): void => {
    // xterm invokes link handlers on every mouse button. A platform context
    // click must only open a menu, even when Ctrl is the activation modifier.
    if (!isPrimaryLinkActivation(event, isMac)) return;
    if (terminalOwnsPointer(terminal)) return;
    const requiredKey = isFunction(key) ? key() : key;
    if (requiredKey && !event[`${requiredKey}Key`]) return;
    const destination = validWebUrl(uri);
    if (!destination) return;
    void open(destination).catch(() => console.warn('link.open', 'dispatch-failed'));
  };
