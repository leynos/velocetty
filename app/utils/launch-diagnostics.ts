/** @file Bound launch diagnostics to known outcomes without connection or process details.
 * startup.mts calls createLaunchDiagnostics to time launches and createRecoveryLogCommand supplies its reporter.
 * desktop-opens and desktop-activation use failureKind to classify errors.
 */
// Arbitrary error names and messages can contain connection details.
export function failureKind(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  return ['Error', 'TypeError', 'RangeError', 'SystemError'].includes(error.name) ? error.name : 'other';
}

export type RecoveryOutcome = 'started' | 'succeeded' | 'failed';
export type RecoveryReporter = (outcome: RecoveryOutcome, error?: unknown) => void;
export type RecoveryLogSink = Readonly<{
  warn: (event: string, fields: Readonly<Record<string, string | number>>) => void;
  debug: (event: string, fields: Readonly<Record<string, string | number>>) => void;
}>;

/** Example: the injected sink receives a bounded recovery event without its exception message. */
export function createRecoveryLogCommand(log: RecoveryLogSink): RecoveryReporter {
  return (outcome, error) => {
    if (outcome === 'failed') {
      log.warn('[desktop-open]', {category: 'local-session-failed', kind: failureKind(error)});
    } else {
      log.debug('[desktop-open]', {category: 'ssh-fallback', outcome});
    }
  };
}

type Span = 'launch' | 'recovery' | 'startup-exit';
type Sample = Readonly<{span: Span; elapsedMs: number}>;

function createLaunchCounters() {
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
  return {readLaunchCounts, recordLaunchOutcome};
}

/** Example: createLaunchDiagnostics(clock, publish, log) owns bounded timings, counts and recovery output. */
export function createLaunchDiagnostics(
  now: () => number,
  publish: (sample: Sample, totals: Readonly<Record<string, number>>) => void,
  log: RecoveryLogSink
) {
  const {readLaunchCounts, recordLaunchOutcome} = createLaunchCounters();
  const reportRecovery = createRecoveryLogCommand(log);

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
