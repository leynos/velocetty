/**
 * @file Report warnings for the configuration applied by start-up or reload.
 *
 * Both commands supply the same custom CSS reporter. Ordinary configuration
 * queries can inspect deprecated classes without advancing advisory state.
 */
import type {configOptions} from '@shared/types/config';
import {getDeprecatedCSS} from './config-queries';
import {getCurrentConfig, hasCurrentConfig} from './current-config';
import type {TermCssDecision} from './custom-css/advisory-policy';

type CustomCssNotifier = (title: string, body: string) => void;
const termCssWarning =
  'termCSS has no effect. Move its rules to css. See https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.';

export type ConfigWarnings = Readonly<{
  notify: CustomCssNotifier;
  customCss: {reportConfig(config: configOptions): TermCssDecision};
}>;

/** Example: reportConfigWarnings(ports) checks the last applied import, staying silent before setup. */
export function reportConfigWarnings({notify, customCss}: ConfigWarnings): void {
  if (!hasCurrentConfig()) return;
  const {config} = getCurrentConfig();
  if (customCss.reportConfig(config).transition === 'warn') notify('Configuration warning', termCssWarning);
  const deprecated = getDeprecatedCSS(config);
  if (deprecated.length === 0) return;
  notify('Configuration warning', `Your configuration uses some deprecated CSS classes (${deprecated.join(', ')})`);
}
