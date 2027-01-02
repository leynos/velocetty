/**
 * @file Reports the DOM renderer for scoped xterm builds.
 *
 * `scoped.ts` substitutes this module for `fallback.ts` when building against
 * the scoped xterm packages. The default `fallback.ts` path installs the
 * Canvas add-on; this replacement leaves the built-in DOM renderer active.
 */

/** Example: selectFallback() reports the default renderer when no WebGL add-on was loaded. */
export const selectFallback = () => 'DOM';
