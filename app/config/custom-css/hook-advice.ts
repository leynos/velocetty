/** @file Compare token-exact findings without disclosing CSS in notifications. */
import {findRetiredStyleHooks} from './retired-style-hooks';
import {hasInertTermCss, type CssSource, type TermCssConfig} from './advisory-policy';

export type AdvisoryConfig = TermCssConfig & CssSource;

export type CustomCssAdvisory =
  | Readonly<{kind: 'legacy'; names: readonly string[]}>
  | Readonly<{kind: 'config'; names: readonly string[]; inert: boolean}>
  | Readonly<{kind: 'plugin'; name: string; names: readonly string[]}>;

/** Example: repeated uses of the same selector produce a single finding. */
export function hookNames(css: string) {
  return [...new Set(findRetiredStyleHooks(css).map(({hook}) => hook.className))];
}

/** Example: a profile can add a finding absent from global CSS. */
export function configFindings(config: AdvisoryConfig): Extract<CustomCssAdvisory, {kind: 'config'}> {
  const sources: CssSource[] = [config, ...(config.profiles ?? []).map(({config: profile}) => profile)];
  const names = [...new Set(sources.flatMap(({css}) => hookNames(css ?? '')))].toSorted();
  const inert = hasInertTermCss(config);
  return {kind: 'config', names, inert};
}
