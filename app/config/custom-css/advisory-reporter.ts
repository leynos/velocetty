/** @file Reports custom CSS configuration advice through an injected notification port. */
import {advice, configFindings, hookNames, type AdvisoryConfig} from './hook-advice';

/** Notification port owned by the configuration composition root. */
export type CustomCssNotifier = (title: string, body: string) => void;
export type CustomCssAdvisoryPorts = Readonly<{notify: CustomCssNotifier}>;

/**
 * Creates a reporter that suppresses unchanged findings across reloads.
 * Example: reporting two non-empty `termCSS` values sends one notification.
 */
export const createCustomCssAdvisoryReporter = ({notify}: CustomCssAdvisoryPorts) => {
  const previous = new Map<string, string>();
  function report(source: string, title: string, names: readonly string[], inert = false) {
    const key = JSON.stringify([names, inert]);
    if (previous.get(source) === key) return;
    if (names.length > 0 || inert) notify(title, advice(names, inert));
    previous.set(source, key);
  }

  return {
    reportConfig(config: AdvisoryConfig): void {
      const {names, inert} = configFindings(config);
      report('config', 'Configuration warning', names, inert);
    },
    reportPlugin(name: string, baseCss: string, decoratedCss: string) {
      const inherited = new Set(hookNames(baseCss));
      const names = hookNames(decoratedCss)
        .filter((hook) => !inherited.has(hook))
        .toSorted();
      report('plugin:' + name, 'Plugin warning: ' + name, names);
      return names;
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
export const reportCustomCssConfig = (config: AdvisoryConfig, notify: CustomCssNotifier): void => {
  let reporter = reporters.get(notify);
  if (reporter === undefined) {
    reporter = createCustomCssAdvisoryReporter({notify});
    reporters.set(notify, reporter);
  }
  reporter.reportConfig(config);
};
