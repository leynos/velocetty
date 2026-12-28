/**
 * @file Identify inert terminal CSS at the root and in profile overrides.
 *
 * advisory-reporter.ts uses the finding transition to suppress repeated
 * warnings across imports. Inspecting a value alone never changes that state.
 */

export type CssSource = Readonly<{css?: string; termCSS?: string}>;
type Profile = Readonly<{config: CssSource}>;

/** The part of an applied configuration this policy reads. */
export type TermCssConfig = Readonly<{termCSS: string; profiles?: readonly Profile[]}>;

/** Example: hasInertTermCss({termCSS: "  "}) is false. Comment-only CSS still counts. */
export const hasInertTermCss = ({termCSS, profiles = []}: TermCssConfig): boolean =>
  termCSS.trim().length > 0 || profiles.some(({config}) => Boolean(config.termCSS?.trim()));

export type TermCssFinding = 'inert-term-css' | 'clear';
export type TermCssDecision = Readonly<{finding: TermCssFinding; transition: 'warn' | 'rearm' | 'unchanged'}>;

/** Example: clearing the last profile override after a warning yields a rearm decision. */
export function termCssDecision(previous: TermCssFinding, config: TermCssConfig): TermCssDecision {
  const finding = hasInertTermCss(config) ? 'inert-term-css' : 'clear';
  if (finding === previous) return {finding, transition: 'unchanged'};
  return {finding, transition: finding === 'clear' ? 'rearm' : 'warn'};
}
