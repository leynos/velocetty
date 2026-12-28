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

type Span = 'launch' | 'recovery' | 'startup-exit';
type Sample = Readonly<{span: Span; elapsedMs: number}>;

/** Example: createLaunchDiagnostics(clock, publish) owns one process's counters and bounded timings. */
export function createLaunchDiagnostics(
  now: () => number,
  publish: (sample: Sample, totals: Readonly<Record<string, number>>) => void
) {
  const counts = {
    'ssh-accepted': 0,
    'ssh-rejected': 0,
    'ssh-launch-failed': 0,
    'ssh-exit-during-startup': 0,
    'local-recovery-started': 0,
    'local-recovery-succeeded': 0,
    'local-recovery-failed': 0
  };

  const readLaunchCounts = () => ({...counts});
  function recordLaunchOutcome(outcome: keyof typeof counts) {
    counts[outcome] += 1;
  }
  function measure(span: 'launch' | 'recovery', command: () => void) {
    const start = now();
    try {
      command();
    } finally {
      publish({span, elapsedMs: now() - start}, readLaunchCounts());
    }
  }
  function startupExit(elapsedMs: number) {
    recordLaunchOutcome('ssh-exit-during-startup');
    publish({span: 'startup-exit', elapsedMs}, readLaunchCounts());
  }
  function recovery(outcome: RecoveryOutcome, error?: unknown) {
    recordLaunchOutcome(`local-recovery-${outcome}`);
    reportRecovery(outcome, error);
  }
  return {readLaunchCounts, recordLaunchOutcome, measure, startupExit, recovery};
}
export type LaunchDiagnostics = ReturnType<typeof createLaunchDiagnostics>;
