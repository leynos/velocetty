/** @file Bound clipboard IPC diagnostics to fixed names and elapsed times.
 * The main clipboard adapter records outcomes here without passing payloads.
 */
import type {SessionOsc52ModeFailure, SessionOsc52ModeReporter} from './session-osc52-mode';

type Operation = 'clipboard.getSessionOsc52Mode' | 'clipboard.readText' | 'clipboard.writeText';
type Sink = (...fields: unknown[]) => void;

/** Example: the first and hundredth missing-profile warnings reach the supplied sink. */
export function createModeWarningSink(warn: Sink): SessionOsc52ModeReporter {
  const counts = new Map<SessionOsc52ModeFailure, number>();
  return (reason, errorClassName) => {
    const count = Math.min(Number.MAX_SAFE_INTEGER, (counts.get(reason) ?? 0) + 1);
    counts.set(reason, count);
    if (count !== 1 && count % 100 !== 0) return;
    warn('clipboard.getSessionOsc52Mode', reason, count, ...(errorClassName ? [errorClassName] : []));
  };
}

/** Example: span('clipboard.readText', read) returns the original text without reporting it. */
export function createClipboardSpan(now: () => number, debug: Sink) {
  const counts = new Map<Operation, number>();
  return function span<T>(operation: Operation, run: () => T): T {
    const start = now();
    try {
      return run();
    } finally {
      const count = Math.min(Number.MAX_SAFE_INTEGER, (counts.get(operation) ?? 0) + 1);
      counts.set(operation, count);
      if (count === 1 || count % 100 === 0) {
        debug('Clipboard IPC', {operation, count, elapsedMs: now() - start});
      }
    }
  };
}
