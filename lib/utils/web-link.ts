/** @file Shared activation policy for plain terminal URLs and OSC 8 hyperlinks. */

type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta' | '';

/** Example: createWebLinkHandler(() => 'ctrl', open) requires Ctrl for either link type. */
export const createWebLinkHandler =
  (modifier: () => Modifier, open: (url: string) => void) =>
  (event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, uri: string): void => {
    const key = modifier();
    if (key && !event[`${key}Key`]) return;
    // The main process validates the destination at the external browser boundary.
    open(uri);
  };
