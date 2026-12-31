/**
 * @file Track advisory-policy.ts transitions for one configuration root.
 *
 * app/config.ts creates one reporter for start-up and its watcher. Each
 * reporter owns its own history, even when two roots share the same notifier.
 */
import {termCssDecision, type TermCssConfig, type TermCssFinding, type TermCssDecision} from './advisory-policy';

/**
 * Creates a reporter that suppresses unchanged findings across reloads.
 * Example: reporting two non-empty `termCSS` values returns one warn transition.
 */
export const createCustomCssAdvisoryReporter = () => {
  let previous: TermCssFinding = 'clear';

  return {
    reportConfig(config: TermCssConfig): TermCssDecision {
      const decision = termCssDecision(previous, config);
      previous = decision.finding;
      return decision;
    }
  };
};
