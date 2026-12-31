/**
 * @file Report warnings for the configuration applied by start-up or reload.
 *
 * Both commands supply the same custom CSS reporter. Ordinary configuration
 * queries can inspect deprecated classes without advancing advisory state.
 */
import type {configOptions} from '@shared/types/config';
import {getDeprecatedCSS} from './config-queries';
import type {CustomCssAdvisory} from './custom-css/hook-advice';
import {CUSTOM_CSS_GUIDE_URL, renderCustomCssAdvisory} from './custom-css-presentation';

type CustomCssNotifier = (title: string, body: string) => void;
export type ConfigWarnings = Readonly<{
  notify: CustomCssNotifier;
  customCss: {
    reportConfig(config: configOptions): CustomCssAdvisory | undefined;
    reportLegacy(names: readonly string[]): CustomCssAdvisory | undefined;
  };
}>;

/** Example: reporting the same applied configuration twice delivers each warning once. */
export function reportConfigWarnings({notify, customCss}: ConfigWarnings, config: configOptions): void {
  const advisories = [customCss.reportConfig(config), customCss.reportLegacy(getDeprecatedCSS(config))];
  for (const advisory of advisories) {
    if (!advisory) continue;
    const {title, body} = renderCustomCssAdvisory(advisory, CUSTOM_CSS_GUIDE_URL);
    notify(title, body);
  }
}
