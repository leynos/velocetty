/**
 * @file Deliver changed custom CSS findings through the injected notification port.
 *
 * Configuration and plug-in commands own separate reporter instances.
 * Neither querying the cached findings nor rendering them sends a notification.
 */
import {termCssDecision, type TermCssDecision, type TermCssFinding} from './advisory-policy';
import {advice, configFindings, hookNames, type AdvisoryConfig} from './hook-advice';

type Advisory = Readonly<{names: readonly string[]}> &
  ({kind: 'config'; inert: boolean} | {kind: 'plugin'; name: string});
type PluginComparison = [name: string, baseCss: string, decoratedCss: string];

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
  function report(finding: Advisory) {
    const {names} = finding;
    const inert = finding.kind === 'config' && finding.inert;
    const source = finding.kind === 'config' ? 'config' : `plugin:${finding.name}`;
    const title = finding.kind === 'config' ? 'Configuration warning' : `Plugin warning: ${finding.name}`;
    if (!inert && names.length === 0) {
      previous.delete(source);
      return;
    }
    const key = JSON.stringify([names, inert]);
    if (previous.get(source) === key) return;
    notify(title, advice(names, inert));
    previous.set(source, key);
  }

  /** Example: fold repeated findings from two profiles into one warning. */
  function reportPluginHooks(name: string, names: readonly string[]): void {
    report({kind: 'plugin', name, names: [...new Set(names)].toSorted()});
  }

  return {
    reportPluginHooks,
    reportConfig(config: AdvisoryConfig): TermCssDecision {
      const decision = termCssDecision(previousTermCss, config);
      const {names, inert} = configFindings(config);
      report({kind: 'config', names, inert});
      previousTermCss = decision.finding;
      return decision;
    },
    forgetPlugin(name: string) {
      previous.delete(`plugin:${name}`);
    },
    reportPlugin(...[name, baseCss, decoratedCss]: PluginComparison) {
      const inherited = new Set(hookNames(baseCss));
      const names = hookNames(decoratedCss)
        .filter((hook) => !inherited.has(hook))
        .toSorted();
      reportPluginHooks(name, names);
      return names;
    }
  };
};
