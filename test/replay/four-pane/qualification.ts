/** @file Reject failed workload interactions even when the process exits normally. */
type Pane = {lines: (string | undefined)[]; webgl: boolean; dom: boolean; canvas: boolean};
type Transition = {minimized: boolean; divider: {before: string | null; after: string | null}};

/** Example: requirePanes(state,2) checks the four visible panes separately from the global context cap. */
export function requirePanes(state: Pane[], contexts: number) {
  if (state.length !== 4 || contexts > 2) throw new Error('Unexpected pane or context count');
  if (state.some((pane) => ![pane.webgl, pane.canvas, pane.dom].some(Boolean)))
    throw new Error('Unknown pane renderer');
}

/** Example: requireRecovery([true,true,true]) rejects a lost shell. */
export function requireRecovery(recovered: boolean[]) {
  if (recovered.length !== 4 || !recovered.every(Boolean)) throw new Error('Four shells did not recover');
}

/** Example: requireTransition(event) detects an absent divider or an ignored minimize command. */
export function requireTransition({minimized, divider}: Transition) {
  if (!minimized) throw new Error('Minimization failed');
  if (!divider.before || !divider.after) throw new Error('Missing divider reading');
  if (divider.before === divider.after) throw new Error('Divider did not move');
}

const workloads = [/[▘▝▖▗]/u, /notcurses-demo/u, /BAUD-CHAFA-/u, /EffectRegistry Demo/u];
const workloadNames = ['recap', 'Notcurses', 'Chafa', 'dashboard'] as const;

/** Example: runningWorkloads(state) rejects four idle shells with echoed launch commands. */
export function runningWorkloads(state: Pick<Pane, 'lines'>[]) {
  return workloads.every((marker, index) => marker.test(state[index]?.lines.join('\n') ?? ''));
}

/** Example: requireWorkloadCheckpoints(state) rejects a pane that lost its visible workload checkpoint. */
export function requireWorkloadCheckpoints(state: Pick<Pane, 'lines'>[]) {
  if (state.length !== workloads.length) throw new Error('Expected four visible workload checkpoints');
  const missing = workloads.flatMap((marker, index) =>
    marker.test(state[index]?.lines.join('\n') ?? '') ? [] : [workloadNames[index]]
  );
  if (missing.length > 0) throw new Error(`Missing visible workload checkpoint: ${missing.join(', ')}`);
}

/** Example: a 60-second run stops after step five even if the final timer wakes a fraction early. */
export function sampleDue({step, elapsed, seconds}: {step: number; elapsed: number; seconds: number}) {
  return step * 10 < seconds && elapsed < seconds * 1000;
}
