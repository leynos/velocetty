/** @file Shared activation policy for plain terminal URLs and OSC 8 hyperlinks.
 * Share activation rules between lib/components/term.tsx and the renderer
 * anchor adapter in anchor-link-activation.ts.
 */
import {validWebUrl} from '@shared/types/links';
import {isFunction} from '@shared/types/guards';
type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta' | '';
type ModifierSource = Modifier | (() => Modifier);

/** Tracks a pointer gesture between the component capture handlers and xterm. */
export type LinkGestureState = Readonly<{
  onPointerDown: (event: Pick<MouseEvent, 'button' | 'shiftKey'>) => void;
  onPointerMove: () => void;
  isStationaryShiftPress: () => boolean;
}>;

/** Creates the per-terminal gesture state consumed by its link handler. */
export const createLinkGestureState = (): LinkGestureState => {
  let stationaryShiftPress = false;
  return {
    onPointerDown: (event) => {
      stationaryShiftPress = event.button === 0 && event.shiftKey;
    },
    onPointerMove: () => {
      stationaryShiftPress = false;
    },
    isStationaryShiftPress: () => stationaryShiftPress
  };
};

/** A macOS Control-click opens the native context menu despite button zero. */
export const isMacControlClick = (event: Pick<MouseEvent, 'button' | 'ctrlKey'>, isMac: boolean): boolean =>
  isMac && event.button === 0 && event.ctrlKey;

/**
 * A macOS Control-click opens a context menu, even though its button is zero.
 * @example `isPrimaryLinkActivation({button: 0, ctrlKey: true}, true)` is false.
 */
export const isPrimaryLinkActivation = (event: Pick<MouseEvent, 'button' | 'ctrlKey'>, isMac: boolean): boolean =>
  event.button === 0 && !isMacControlClick(event, isMac);

type PointerOwner = {
  readonly modes: Pick<import('@xterm/xterm').Terminal['modes'], 'mouseTrackingMode'>;
  hasSelection(): boolean;
};

type Pointer = {terminal: PointerOwner; gesture: Pick<LinkGestureState, 'isStationaryShiftPress'>};

function terminalOwnsPointer(pointer: Pointer | undefined, modifier: Modifier): boolean {
  if (!pointer) return false;
  if (pointer.terminal.modes.mouseTrackingMode !== 'none') return true;
  // Shift-click extends a previous selection before xterm calls the handler.
  // An unanchored drag can leave no selection. Only a stationary press opens the link.
  if (modifier === 'shift') return !pointer.gesture.isStationaryShiftPress();
  return pointer.terminal.hasSelection();
}

/** Example: createWebLinkHandler(() => 'ctrl', open, false) requires Ctrl for either link type. */
export const createWebLinkHandler =
  (key: ModifierSource, open: (url: string) => Promise<void>, isMac: boolean, pointer?: Pointer) =>
  (event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, uri: string): void => {
    // xterm invokes link handlers on every mouse button. A platform context
    // click must only open a menu, even when Ctrl is the activation modifier.
    if (!isPrimaryLinkActivation(event, isMac)) return;
    const requiredKey = isFunction(key) ? key() : key;
    if (requiredKey && !event[`${requiredKey}Key`]) return;
    if (terminalOwnsPointer(pointer, requiredKey)) return;
    const destination = validWebUrl(uri);
    if (!destination) return;
    void open(destination).catch(() => console.warn('link.open', 'dispatch-failed'));
  };
