/** @file Return recoverable marker and raster failures for the timed schedule. */
import {requireCompletePresentedCheckpoints, type PanePresentationEvidence} from './presented';
import type {WorkloadMarkerStatus} from './qualification';
import type {IncompleteSample} from './recovery';

/** Example: presentationFailures({step: 1, evidence}) returns [] for four verified pairs. */
export function presentationFailures({
  step,
  evidence
}: Readonly<{step: number; evidence: readonly PanePresentationEvidence[]}>): IncompleteSample[] {
  try {
    requireCompletePresentedCheckpoints(evidence);
    return [];
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return [{step, reason: error.message}];
  }
}

/** Example: markerFailures({step: 1, checkpoint: 'final', markers}) names missing workloads. */
export function markerFailures({
  step,
  checkpoint,
  markers
}: Readonly<{step: number; checkpoint: 'sample' | 'final'; markers: WorkloadMarkerStatus}>): IncompleteSample[] {
  if (markers.status === 'complete') return [];
  return [{step, reason: `${checkpoint} workload markers missing: ${markers.missing.join(', ')}`}];
}

/** Example: a restore miss is reported beside marker and presentation misses. */
export function scheduledSampleFailures({
  step,
  restoreGlyphFailure,
  markers,
  presented
}: Readonly<{
  step: number;
  restoreGlyphFailure: string | null;
  markers: WorkloadMarkerStatus;
  presented: readonly PanePresentationEvidence[];
}>): IncompleteSample[] {
  const restore = restoreGlyphFailure
    ? [{step, reason: `Restore selected glyphs incomplete: ${restoreGlyphFailure}`}]
    : [];
  return [
    ...restore,
    ...markerFailures({step, checkpoint: 'sample', markers}),
    ...presentationFailures({step, evidence: presented})
  ];
}
