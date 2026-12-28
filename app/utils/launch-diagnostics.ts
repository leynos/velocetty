/** @file Bound launch diagnostics to known outcomes without connection or process details. */
// Arbitrary error names and messages can contain connection details.
export function failureKind(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  return ['Error', 'TypeError', 'RangeError', 'SystemError'].includes(error.name) ? error.name : 'other';
}

export type RecoveryOutcome = 'started' | 'succeeded' | 'failed';

/** Example: reportRecovery('failed', error) records a safe class and omits the error message. */
export function reportRecovery(outcome: RecoveryOutcome, error?: unknown) {
  recordLaunchOutcome(`local-recovery-${outcome}`);
  if (outcome === 'failed') {
    console.warn('[desktop-open]', {category: 'local-session-failed', kind: failureKind(error)});
  } else {
    console.debug('[desktop-open]', {category: 'ssh-fallback', outcome});
  }
}

const counts = {
  'ssh-accepted': 0,
  'ssh-rejected': 0,
  'ssh-launch-failed': 0,
  'ssh-exit-during-startup': 0,
  'local-recovery-started': 0,
  'local-recovery-succeeded': 0,
  'local-recovery-failed': 0
};

/** Example: recordLaunchOutcome('ssh-accepted') counts one validated activation. */
export function recordLaunchOutcome(outcome: keyof typeof counts) {
  counts[outcome] += 1;
}

/** Example: readLaunchCounts()['ssh-rejected'] is the process total at the time of the query. */
export const readLaunchCounts = () => ({...counts});
