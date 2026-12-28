/**
 * @file Deliver changed custom CSS findings through the injected notification port.
 *
 * Configuration and plug-in commands own separate reporter instances.
 * Neither querying the cached findings nor rendering them sends a notification.
 */
import {termCssDecision, type TermCssDecision, type TermCssFinding} from './advisory-policy';
import {advice, configFindings, hookNames, type AdvisoryConfig} from './hook-advice';

/** Notification port owned by the configuration composition root. */
export type CustomCssNotifier = (title: string, body: string) => void;
export type CustomCssAdvisoryPorts = Readonly<{notify: CustomCssNotifier}>;

/**
 * Creates a reporter that suppresses unchanged findings across reloads.
 * Example: reporting two non-empty `termCSS` values sends one notification.
 */
export const createCustomCssAdvisoryReporter = ({notify}: CustomCssAdvisoryPorts) => {
  let previousTermCss: TermCssFinding = 'clear';
  const previous = new Map<string, string>();
  function report(source: string, title: string, names: readonly string[], inert = false) {
    if (!inert && names.length === 0) {
      previous.delete(source);
      return;
    }
    const key = JSON.stringify([names, inert]);
    if (previous.get(source) === key) return;
    notify(title, advice(names, inert));
    previous.set(source, key);
  }

  return {
    reportConfig(config: AdvisoryConfig): TermCssDecision {
      const decision = termCssDecision(previousTermCss, config);
      const {names, inert} = configFindings(config);
      report('config', 'Configuration warning', names, inert);
      previousTermCss = decision.finding;
      return decision;
    },
    forgetPlugin(name: string) {
      previous.delete(`plugin:${name}`);
    },
    reportPlugin(name: string, baseCss: string, decoratedCss: string) {
      const inherited = new Set(hookNames(baseCss));
      const names = hookNames(decoratedCss)
        .filter((hook) => !inherited.has(hook))
        .toSorted();
      report(`plugin:${name}`, `Plugin warning: ${name}`, names);
      return names;
    }
  };
};
