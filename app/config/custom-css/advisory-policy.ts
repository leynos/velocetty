/** @file Identify inert terminal CSS at the root and in profile overrides. */

export type CssSource = Readonly<{css?: string; termCSS?: string}>;
type Profile = Readonly<{config: CssSource}>;

/** The part of an applied configuration this policy reads. */
export type TermCssConfig = Readonly<{termCSS: string; profiles?: readonly Profile[]}>;

/** Example: hasInertTermCss({termCSS: "  "}) is false. Comment-only CSS still counts. */
export const hasInertTermCss = ({termCSS, profiles = []}: TermCssConfig): boolean =>
  termCSS.trim().length > 0 || profiles.some(({config}) => Boolean(config.termCSS?.trim()));
