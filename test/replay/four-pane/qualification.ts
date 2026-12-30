/** @file Reject failed workload interactions even when the process exits normally. */
import {workloadMarkers, workloadNames} from './continuity';
export {workloadMarkers, workloadNames} from './continuity';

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

export type WorkloadMarkerStatus = Readonly<{
  status: 'complete' | 'incomplete';
  missing: readonly string[];
}>;

type VisiblePane = Pick<Pane, 'lines'>;

function paneText(pane: VisiblePane | undefined) {
  return pane?.lines.join('\n') ?? '';
}

function missingWorkloads(state: readonly VisiblePane[]) {
  return workloadNames.filter((_name, index) => !workloadMarkers[index].test(paneText(state[index])));
}

const dashboardReadinessText = [
  'Click buttons to see effects! Mouse support enabled.',
  'Controls: 1/2/3 - Click buttons, c - Clear message, q/Esc - Quit'
] as const;

/** Example: runningWorkloads(state) rejects a dashboard title without its controls. */
export function runningWorkloads(state: VisiblePane[]) {
  if (missingWorkloads(state).length > 0) return false;
  const dashboard = paneText(state[3]);
  return dashboardReadinessText.every((text) => dashboard.includes(text));
}

/** Example: workloadMarkerStatus(state) lists panes missing their visible markers. */
export function workloadMarkerStatus(state: VisiblePane[]): WorkloadMarkerStatus {
  if (state.length !== workloadMarkers.length) throw new Error('Expected four visible workload checkpoints');
  const missing = missingWorkloads(state);
  return {status: missing.length === 0 ? 'complete' : 'incomplete', missing};
}

/** Example: requireWorkloadCheckpoints(state) rejects a pane that lost its visible workload checkpoint. */
export function requireWorkloadCheckpoints(state: VisiblePane[]) {
  const markers = workloadMarkerStatus(state);
  if (markers.status === 'incomplete') {
    const {missing} = markers;
    throw new Error(`Missing visible workload checkpoint: ${missing.join(', ')}`);
  }
}

/** Example: a 60-second run stops after step five even if the final timer wakes a fraction early. */
export function sampleDue({step, elapsed, seconds}: {step: number; elapsed: number; seconds: number}) {
  return step * 10 < seconds && elapsed < seconds * 1000;
}
