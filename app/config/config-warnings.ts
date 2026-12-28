/**
 * @file Report warnings for the configuration applied by start-up or reload.
 *
 * Both commands supply the same custom CSS reporter. Ordinary configuration
 * queries can inspect deprecated classes without advancing advisory state.
 */
import type {configOptions} from '@shared/types/config';
import {getDeprecatedCSS} from './config-queries';
import {getCurrentConfig, hasCurrentConfig} from './current-config';
import type {AdvisoryDecision} from './custom-css/advisory-reporter';

type CustomCssNotifier = (title: string, body: string) => void;
export type ConfigWarnings = Readonly<{
  notify: CustomCssNotifier;
  customCss: {reportConfig(config: configOptions): AdvisoryDecision};
}>;

/** Example: reportConfigWarnings(ports) checks the last applied import, staying silent before setup. */
export function reportConfigWarnings({notify, customCss}: ConfigWarnings): void {
  if (!hasCurrentConfig()) return;
  const {config} = getCurrentConfig();
  const {warning} = customCss.reportConfig(config);
  if (warning) notify('Configuration warning', warning);
  const deprecated = getDeprecatedCSS(config);
  if (deprecated.length === 0) return;
  notify('Configuration warning', `Your configuration uses some deprecated CSS classes (${deprecated.join(', ')})`);
}
