/**
 * @file Suppress repeated custom CSS findings and return structured advisories.
 * Configuration and plug-in commands own separate reporter instances; the
 * caller renders each returned advisory through its presentation adapter.
 */
import {configFindings, type AdvisoryConfig, type CustomCssAdvisory} from './hook-advice';

/**
 * Creates a reporter that suppresses unchanged findings across reloads.
 * Example: reporting two non-empty `termCSS` values produces one advisory.
 */
export const createCustomCssAdvisoryReporter = () => {
  const previous = new Map<string, string>();
  function report(source: string, advisory: CustomCssAdvisory | undefined) {
    if (!advisory) {
      previous.delete(source);
      return;
    }
    const hasFinding = advisory.names.length > 0 || (advisory.kind === 'config' && advisory.inert);
    if (!hasFinding) {
      previous.delete(source);
      return;
    }
    const key = JSON.stringify(advisory);
    if (previous.get(source) === key) return;
    previous.set(source, key);
    return advisory;
  }

  /** Example: fold repeated findings from two profiles into one advisory. */
  function reportPluginHooks(name: string, names: readonly string[]) {
    const uniqueNames = [...new Set(names)].toSorted();
    const advisory = uniqueNames.length > 0 ? {kind: 'plugin' as const, name, names: uniqueNames} : undefined;
    return report(`plugin:${name}`, advisory);
  }

  return {
    reportPluginHooks,
    reportLegacy(names: readonly string[]) {
      return report('legacy', {kind: 'legacy', names});
    },
    reportConfig(config: AdvisoryConfig): CustomCssAdvisory | undefined {
      return report('config', configFindings(config));
    },
    forgetPlugin(name: string) {
      previous.delete(`plugin:${name}`);
    }
  };
};
