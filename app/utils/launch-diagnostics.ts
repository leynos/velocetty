/** @file Bound launch diagnostics to known outcomes without connection or process details. */
// Arbitrary error names and messages can contain connection details.
export function failureKind(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  return ['Error', 'TypeError', 'RangeError', 'SystemError'].includes(error.name) ? error.name : 'other';
}

export type RecoveryOutcome = 'started' | 'succeeded' | 'failed';

/** Example: reportRecovery('failed', error) records a safe class and omits the error message. */
export function reportRecovery(outcome: RecoveryOutcome, error?: unknown) {
  if (outcome === 'failed') {
    console.warn('[desktop-open]', {category: 'local-session-failed', kind: failureKind(error)});
  } else {
    console.debug('[desktop-open]', {category: 'ssh-fallback', outcome});
  }
}
