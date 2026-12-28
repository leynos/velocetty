/**
 * @file Return changed custom CSS findings to the calling command.
 *
 * Configuration and plug-in commands own separate reporter instances.
 * Neither querying the cached findings nor rendering them sends a notification.
 */
import {termCssDecision, type TermCssDecision, type TermCssFinding} from './advisory-policy';
import {advice, configFindings, type AdvisoryConfig} from './hook-advice';

type Advisory = Readonly<{names: readonly string[]}> &
  ({kind: 'config'; inert: boolean} | {kind: 'plugin'; name: string});
export type AdvisoryDecision = TermCssDecision & {readonly warning?: string};

/**
 * Creates a reporter that suppresses unchanged findings across reloads.
 * Example: reporting two non-empty `termCSS` values produces one warning.
 */
export const createCustomCssAdvisoryReporter = () => {
  let previousTermCss: TermCssFinding = 'clear';
  const previous = new Map<string, string>();
  function report(finding: Advisory) {
    const {names} = finding;
    const inert = finding.kind === 'config' && finding.inert;
    const source = finding.kind === 'config' ? 'config' : `plugin:${finding.name}`;
    if (!inert && names.length === 0) {
      previous.delete(source);
      return;
    }
    const key = JSON.stringify([names, inert]);
    if (previous.get(source) === key) return;
    previous.set(source, key);
    return advice(names, inert);
  }

  /** Example: fold repeated findings from two profiles into one warning. */
  function reportPluginHooks(name: string, names: readonly string[]) {
    return report({kind: 'plugin', name, names: [...new Set(names)].toSorted()});
  }

  return {
    reportPluginHooks,
    reportConfig(config: AdvisoryConfig): AdvisoryDecision {
      const decision = termCssDecision(previousTermCss, config);
      const {names, inert} = configFindings(config);
      const warning = report({kind: 'config', names, inert});
      previousTermCss = decision.finding;
      return warning ? {...decision, warning} : decision;
    },
    forgetPlugin(name: string) {
      previous.delete(`plugin:${name}`);
    }
  };
};
