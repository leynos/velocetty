/**
 * @file Derive the comparison and telemetry report from completed observations.
 * recovery.ts persists this report before recovery-verdict.ts judges the observed frame and context counts.
 */
import {type fingerprint, mismatch} from './compare';
import type {RecoveryMode} from './surfaces';
import type {mountMeasureAndRemoveFontSample} from './browser-fonts';

type Signature = ReturnType<typeof fingerprint>;
/** Example: no sampled match gives null latency even when the later settled frame matches. */
export function recoveryDecision(
  reference: Signature,
  recovered: Signature,
  samples: readonly {hash: string; elapsed: number}[]
) {
  const index = samples.findIndex(({hash}) => hash === reference.picture);
  return {
    difference: mismatch(reference, recovered),
    firstCurrentSample: index === -1 ? null : index,
    latency: index === -1 ? null : samples[index].elapsed
  };
}

/** Example: a registration reported without a matching mounted pane flags a telemetry mismatch. */
export function recoveryTelemetry(
  environment: {fallbacks: Record<string, number>; contexts: {current: number}},
  restoredContexts: number
) {
  return {
    evictions: environment.fallbacks['pool-evicted'] ?? 0,
    telemetryMismatch: environment.contexts.current !== restoredContexts
  };
}

type RecordedFrame = {signature: Signature; state: {cursor: readonly number[]}};
type RecordedScenario = {
  recovered: RecordedFrame;
  frames: readonly {hash: string; elapsed: number}[];
  restoredContexts: number;
  environment: Parameters<typeof recoveryTelemetry>[0];
  pressure: {schedule: object; counts: number[]; observations: number};
};

/** Example: buildRecoveryReport uses only completed observations and never starts a browser probe. */
export function buildRecoveryReport<S extends RecordedScenario, R extends RecordedFrame>(
  mode: RecoveryMode,
  platformFonts: Awaited<ReturnType<typeof mountMeasureAndRemoveFontSample>>,
  scenario: S & {recovered: R},
  reference: R
) {
  const {frames, recovered, pressure, ...observations} = scenario;
  const {environment, restoredContexts} = observations;
  const report = {
    mode,
    ...observations,
    schedule: pressure.schedule,
    counts: pressure.counts,
    deliveryObservations: pressure.observations,
    after: recovered.state,
    ...recoveryDecision(reference.signature, recovered.signature, frames),
    presentationSamples: frames.map(({hash, elapsed}) => ({hash, elapsed})),
    ...recoveryTelemetry(environment, restoredContexts),
    signature: recovered.signature,
    reference: reference.signature,
    platformFonts
  };
  return {report, recovered, reference};
}
