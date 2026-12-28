/**
 * @file Report warnings for the configuration applied by start-up or reload.
 *
 * Both commands supply the same custom CSS reporter. Ordinary configuration
 * queries can inspect deprecated classes without advancing advisory state.
 */
import type {configOptions} from '@shared/types/config';
import {getDeprecatedCSS} from './config-queries';
import {getCurrentConfig, hasCurrentConfig} from './current-config';
import type {CustomCssAdvisory} from './custom-css/hook-advice';
import {CUSTOM_CSS_GUIDE_URL, renderCustomCssAdvisory} from './custom-css-presentation';

type CustomCssNotifier = (title: string, body: string) => void;
export type ConfigWarnings = Readonly<{
  notify: CustomCssNotifier;
  customCss: {reportConfig(config: configOptions): CustomCssAdvisory | undefined};
}>;

/** Example: reportConfigWarnings(ports) checks the last applied import, staying silent before setup. */
export function reportConfigWarnings({notify, customCss}: ConfigWarnings): void {
  if (!hasCurrentConfig()) return;
  const {config} = getCurrentConfig();
  const advisory = customCss.reportConfig(config);
  if (advisory) {
    const {title, body} = renderCustomCssAdvisory(advisory, CUSTOM_CSS_GUIDE_URL);
    notify(title, body);
  }
  const deprecated = getDeprecatedCSS(config);
  if (deprecated.length === 0) return;
  notify('Configuration warning', `Your configuration uses some deprecated CSS classes (${deprecated.join(', ')})`);
}
