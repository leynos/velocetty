/** @file Keep atlas-specific pane selectors at one browser boundary. */

export const atlasSelectors = {
  inactivePane: '.term_fit:not(.term_active) > .term_wrapper',
  inactiveRows: '.term_fit:not(.term_active) > .term_wrapper .xterm-rows'
} as const;
