/** @file Count OSC 52 outcomes and emit bounded, payload-free diagnostics.
 * createClipboardDiagnostics aggregates ClipboardOutcomeCounts from
 * osc52-protocol.ts for the renderer root in lib/index.tsx.
 */
import type {ClipboardDiagnostic, ClipboardProtocolFailure} from './osc52-protocol';

export type {ClipboardDiagnostic} from './osc52-protocol';

/** Fixed process-local outcome counters with no user-provided labels. */
export type ClipboardOutcome =
  | 'granted'
  | 'refused'
  | 'rate-limited'
  | 'mode-denied'
  | 'port-failure'
  | 'prompt-expired'
  | 'prompt-failed'
  | ClipboardProtocolFailure
  | 'pane-inactive'
  | 'pane-disposed';

/** A stable snapshot of the clipboard outcome counters. */
export type ClipboardOutcomeCounts = Readonly<Record<ClipboardOutcome, number>>;

const maxCount = Number.MAX_SAFE_INTEGER;

function outcomeFor(reason: ClipboardDiagnostic): ClipboardOutcome {
  switch (reason) {
    case 'granted': {
      return 'granted';
    }
    case 'prompt-refused': {
      return 'refused';
    }
    case 'prompt-rate-limited': {
      return 'rate-limited';
    }
    case 'mode-denied': {
      return 'mode-denied';
    }
    case 'port-failure': {
      return 'port-failure';
    }
    default: {
      return reason;
    }
  }
}

type ClipboardDiagnostics = Readonly<{
  report: (reason: ClipboardDiagnostic) => void;
  snapshot: () => ClipboardOutcomeCounts;
}>;

/**
 * Creates one bounded reporter for the renderer's OSC 52 ports.
 *
 * @example
 * ```ts
 * const diagnostics = createClipboardDiagnostics((reason, count) =>
 *   console.warn('OSC 52', reason, count)
 * );
 * diagnostics.report('prompt-refused');
 * diagnostics.snapshot().refused; // 1
 * ```
 */
export function createClipboardDiagnostics(
  log: (reason: ClipboardDiagnostic, count: number) => void
): ClipboardDiagnostics {
  const counts: Record<ClipboardOutcome, number> = {
    granted: 0,
    'mode-denied': 0,
    'port-failure': 0,
    'prompt-expired': 0,
    'prompt-failed': 0,
    'rate-limited': 0,
    'pane-inactive': 0,
    'pane-disposed': 0,
    'malformed-request': 0,
    'unsupported-selector': 0,
    'request-too-large': 0,
    'empty-payload': 0,
    'encoded-payload-too-large': 0,
    'invalid-base64': 0,
    'non-canonical-base64': 0,
    'decoded-payload-too-large': 0,
    'invalid-utf8': 0,
    'text-too-large': 0,
    refused: 0
  };

  return {
    report: (reason) => {
      const outcome = outcomeFor(reason);
      const count = Math.min(maxCount, counts[outcome] + 1);
      counts[outcome] = count;
      const firstFailure = reason !== 'granted' && reason !== 'mode-denied' && count === 1;
      if (!firstFailure && count % 100 !== 0) return;
      log(reason, count);
    },
    snapshot: () => ({...counts})
  };
}

/** Example: pass console.warn to record bounded renderer summaries with fixed labels only. */
export function createClipboardDiagnosticLogger(warn: (...values: unknown[]) => void) {
  const diagnostics = createClipboardDiagnostics((reason, count) => {
    warn('OSC 52', reason, count);
    if (count % 100 === 0) warn('OSC 52 totals', diagnostics.snapshot());
  });
  return diagnostics;
}
