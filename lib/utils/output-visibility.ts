/** @file Adapts document visibility for the terminal output visibility controller. */
export interface OutputVisibilitySource {
  isDocumentHidden(): boolean;
  subscribe(listener: () => void): () => void;
}

/** A named fallback for standalone components without a browser visibility source. */
export const VISIBLE_OUTPUT_SOURCE: OutputVisibilitySource = {
  isDocumentHidden: () => false,
  subscribe: () => () => {}
};

type VisibilityDocument = {
  readonly hidden: boolean;
  addEventListener(event: 'visibilitychange', listener: () => void): void;
  removeEventListener(event: 'visibilitychange', listener: () => void): void;
};

/** Adapts the host document at the renderer composition root.
 * Example: createDocumentVisibilitySource(document).subscribe(onVisibilityChange).
 */
export const createDocumentVisibilitySource = (document: VisibilityDocument): OutputVisibilitySource => ({
  isDocumentHidden: () => document.hidden,
  subscribe(listener) {
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  }
});

/** Ignores callbacks retained by a visibility source after the pane detaches.
 * Example: const stop = observeOutputVisibility(source, sync); stop();
 */
export function observeOutputVisibility(source: OutputVisibilitySource, sync: () => void): () => void {
  let active = true;
  const unsubscribe = source.subscribe(() => {
    if (active) sync();
  });
  return () => {
    active = false;
    unsubscribe();
  };
}
