/**
 * @file Deliver advisory-policy.ts decisions through the configuration notifier.
 *
 * app/config.ts creates one reporter for start-up and its watcher. Each
 * reporter owns its own history, even when two roots share the same notifier.
 */
import {termCssDecision, type TermCssConfig, type TermCssFinding, type TermCssDecision} from './advisory-policy';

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
  let previous: TermCssFinding = 'clear';

  return {
    reportConfig(config: TermCssConfig): TermCssDecision {
      const decision = termCssDecision(previous, config);
      if (decision.transition === 'warn') notify('Configuration warning', termCssWarning);
      previous = decision.finding;
      return decision;
    }
  };
};
