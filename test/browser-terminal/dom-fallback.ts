/** @file Scoped xterm uses its built-in DOM renderer without the retired Canvas add-on. */

/** Example: selectFallback() reports the default renderer when no WebGL add-on was loaded. */
export const selectFallback = () => 'DOM';
