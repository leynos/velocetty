/** @file Reports custom CSS configuration advice through an injected notification port. */
import {hasInertTermCss, type TermCssConfig} from './advisory-policy';

/** Notification port owned by the configuration composition root. */
export type CustomCssNotifier = (title: string, body: string) => void;
export type CustomCssAdvisoryPorts = Readonly<{notify: CustomCssNotifier}>;

const termCssWarning =
  'termCSS has no effect. Move its rules to css. See https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.';

/**
 * Creates a reporter that suppresses unchanged findings across reloads.
 * Example: reporting two non-empty `termCSS` values sends one notification.
 */
export const createCustomCssAdvisoryReporter = ({notify}: CustomCssAdvisoryPorts) => {
  let wasTermCssReported = false;

  return {
    reportConfig(config: TermCssConfig): void {
      const hasInertValue = hasInertTermCss(config);
      if (hasInertValue && !wasTermCssReported) notify('Configuration warning', termCssWarning);
      wasTermCssReported = hasInertValue;
    }
  };
};

// The composition root passes the same notifier on start-up and reload. Keep
// its reporter across both paths without widening the configuration API.
const reporters = new WeakMap<CustomCssNotifier, ReturnType<typeof createCustomCssAdvisoryReporter>>();

/**
 * Reports advice for a configured notification port.
 * Example: two calls with the same notifier and finding notify once.
 */
export const reportCustomCssConfig = (config: TermCssConfig, notify: CustomCssNotifier): void => {
  let reporter = reporters.get(notify);
  if (reporter === undefined) {
    reporter = createCustomCssAdvisoryReporter({notify});
    reporters.set(notify, reporter);
  }
  reporter.reportConfig(config);
};
