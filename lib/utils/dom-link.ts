/** @file Extracts an explicit renderer anchor's destination and visible label. */
import {linkTarget, visibleLinkText, type LinkTarget} from '@shared/types/links';

/**
 * Resolves the nearest anchor without guessing a destination from its label.
 *
 * @example A child of `<a href="https://example.org/">Build log ✓</a>`
 * resolves to that destination and the visible label.
 */
export const anchorLinkTarget = (target: EventTarget | null): LinkTarget | null => {
  const anchor = nearestAnchor(target);
  if (!anchor) return null;
  return linkTarget({
    kind: 'anchor',
    url: anchor.getAttribute('href'),
    // An icon-only anchor can contain hidden text that must stay off the clipboard.
    // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- Link labels must match what users can see.
    text: visibleLinkText(anchor.innerText)
  });
};

/** Finds an anchor through child elements or text nodes in the same DOM realm. */
export const nearestAnchor = (target: EventTarget | null): HTMLAnchorElement | null => {
  let element: Element | null = null;
  if (target instanceof globalThis.window.Element) element = target;
  else if (target instanceof globalThis.window.Node) element = target.parentElement;
  const anchor = element?.closest('a[href]');
  return anchor instanceof globalThis.window.HTMLAnchorElement ? anchor : null;
};
