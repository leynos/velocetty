/** @file Resolve terminal link context-menu actions outside the React adapter.
 * This keeps hit testing and its fixed diagnostics in one place while callers
 * own only event cancellation and menu delivery.
 */
import type {Terminal} from '@xterm/xterm';
import type {LinkTarget} from '@shared/types/links';
import {resolveTerminalLink} from './xterm-link-hit';

/** A context-menu action for a terminal link, or a deliberate no-op. */
export type TerminalLinkMenuAction = Readonly<{kind: 'none'}> | Readonly<{kind: 'open-link'; target: LinkTarget}>;

/**
 * Resolves a context-menu action without exposing link contents in diagnostics.
 *
 * @example terminalLinkMenuAction(terminal, event) returns `open-link` for a
 * hit and `none` when no link occupies the pointer.
 */
export const terminalLinkMenuAction = (
  terminal: Terminal,
  event: MouseEvent,
  shouldReportUnavailable = false
): TerminalLinkMenuAction => {
  const link = resolveTerminalLink(terminal, event);
  if (link.kind === 'unavailable' && shouldReportUnavailable) {
    console.warn('terminal-link', link.reason);
  }
  return link.kind === 'hit' ? {kind: 'open-link', target: link.target} : {kind: 'none'};
};
