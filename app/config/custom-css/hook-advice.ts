/** @file Compare token-exact findings without disclosing CSS in notifications. */
import {findRetiredStyleHooks} from './retired-style-hooks';
import {hasInertTermCss, type TermCssConfig} from './advisory-policy';

type Source = Readonly<{css?: string; termCSS?: string}>;
export type AdvisoryConfig = TermCssConfig & Source & {readonly profiles?: readonly {readonly config: Source}[]};

const guide = 'https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css';

/** Example: repeated uses of the same selector produce a single finding. */
export function hookNames(css: string) {
  return [...new Set(findRetiredStyleHooks(css).map(({hook}) => hook.className))];
}

/** Example: a profile can add a finding absent from global CSS. */
export function configFindings(config: AdvisoryConfig) {
  const sources: Source[] = [config, ...(config.profiles ?? []).map(({config: profile}) => profile)];
  const names = [...new Set(sources.flatMap(({css}) => hookNames(css ?? '')))].toSorted();
  const inert = sources.some(({termCSS}) => hasInertTermCss({termCSS: termCSS ?? ''}));
  return {names, inert};
}

/** Example: keep a long list readable by naming the first five hooks. */
export function advice(names: readonly string[], inert: boolean) {
  const messages: string[] = [];
  if (names.length > 0) {
    const selectors = names
      .slice(0, 5)
      .map((name) => '.' + name)
      .join(', ');
    const remaining = names.length > 5 ? ' and ' + (names.length - 5) + ' more' : '';
    messages.push('Retired CSS selectors: ' + selectors + remaining + '.');
  }
  if (inert) messages.push('termCSS has no effect. Move its rules to css.');
  return [...messages, 'See ' + guide + '.'].join(' ');
}
