/** @file Count OSC 52 outcomes and emit bounded, payload-free diagnostics. */
import type {ClipboardFailure} from './osc52-types';
import type {ClipboardProtocolFailure} from './osc52-protocol';

/** The fixed reason vocabulary accepted by the renderer's diagnostic sink. */
export type ClipboardDiagnostic = ClipboardFailure | ClipboardProtocolFailure | 'granted';

/** Fixed process-local outcome counters with no user-provided labels. */
export type ClipboardOutcome = 'granted' | 'refused' | 'rate-limited' | 'mode-denied' | 'port-failure';

/** A stable snapshot of the five clipboard outcome counters. */
export type ClipboardOutcomeCounts = Readonly<Record<ClipboardOutcome, number>>;

const maxCount = Number.MAX_SAFE_INTEGER;

function outcomeFor(reason: ClipboardDiagnostic): ClipboardOutcome | undefined {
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
      return undefined;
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
    'rate-limited': 0,
    refused: 0
  };
  const seen = new Set<ClipboardDiagnostic>();

  return {
    report: (reason) => {
      const outcome = outcomeFor(reason);
      if (outcome !== undefined) counts[outcome] = Math.min(maxCount, counts[outcome] + 1);

      const count = outcome === undefined ? 1 : counts[outcome];
      const firstFailure = reason !== 'granted' && reason !== 'mode-denied' && !seen.has(reason);
      if (!firstFailure && count % 100 !== 0) return;
      seen.add(reason);
      log(reason, count);
    },
    snapshot: () => ({...counts})
  };
}
