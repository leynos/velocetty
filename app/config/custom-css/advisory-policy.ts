/** @file Identifies configuration in the inert terminal CSS setting. */

/** The part of an applied configuration this policy reads. */
export type TermCssConfig = Readonly<{termCSS: string}>;

/** True for any non-whitespace value, including comment-only CSS. */
export const hasInertTermCss = (config: TermCssConfig): boolean => config.termCSS.trim().length > 0;
