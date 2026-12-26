/** @file Shared activation policy for plain terminal URLs and OSC 8 hyperlinks. */
type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta' | '';

/** Example: createWebLinkHandler('ctrl', open) requires Ctrl for either link type. */
export const createWebLinkHandler =
  (key: Modifier, open: (url: string) => Promise<void>) =>
  (event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, uri: string): void => {
    if (key && !event[`${key}Key`]) return;
    let destination: URL;
    try {
      destination = new URL(uri);
    } catch {
      return;
    }
    if (destination.protocol !== 'https:' && destination.protocol !== 'http:') return;
    void open(destination.href).catch(() => console.warn('Unable to open external link'));
  };
