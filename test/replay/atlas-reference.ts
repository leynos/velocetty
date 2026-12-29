/**
 * @file Compare the measured atlas fallback with an independent renderer window.
 * atlas-trial.ts owns turnover sequencing and atlas-capture.ts persists reads.
 */
import {verifyFallback, verifyState} from './atlas-checks';
import {matchGrid, paint, prepareWindowForMeasurement} from './atlas-commands';
import type {AtlasEvidence} from './atlas-evidence';
import {captureSplitAndPersist, type CropDigest} from './atlas-capture';
import {digest} from './digest';
import {glyphCycle} from './glyphs';
import {openSplit} from './surfaces';
import {observe, type TrialProbe, type Turnover} from './atlas-trial';

export type ReferencePorts = Readonly<{
  prepareWindowForMeasurement: typeof prepareWindowForMeasurement;
  observe: typeof observe;
  openSplit: typeof openSplit;
  matchGrid: typeof matchGrid;
  paint: typeof paint;
  captureSplitAndPersist: typeof captureSplitAndPersist;
}>;
type ReferenceOptions = Readonly<{
  trialEvidence: AtlasEvidence;
  digestCrop?: CropDigest;
  ports?: ReferencePorts;
}>;

const defaultCropDigest: CropDigest = (crop) => digest(crop);
export const defaultReferencePorts: ReferencePorts = {
  prepareWindowForMeasurement,
  observe,
  openSplit,
  matchGrid,
  paint,
  captureSplitAndPersist
};

/** Example: compareReference checks an independent WebGL-disabled split against both fallback captures. */
export async function compareReference(
  probe: TrialProbe,
  evidence: AtlasEvidence,
  observed: Turnover,
  {trialEvidence, digestCrop = defaultCropDigest, ports = defaultReferencePorts}: ReferenceOptions
) {
  const {fallback, artifact} = observed;
  if (!fallback || artifact !== probe.build.artifact.sha256) throw new Error('Missing matching fallback trial');
  await ports.prepareWindowForMeasurement(probe, false);
  await ports.observe(
    probe,
    evidence,
    async (trial) => {
      await evidence.report('build', probe.build);
      await ports.openSplit(probe.page);
      // A fresh DOM pane may fit a different grid, so transfer measured dimensions.
      await ports.matchGrid(probe.page, fallback.initial);
      await ports.paint(probe.page, glyphCycle().start);
      const state = await ports.captureSplitAndPersist({...trial, app: probe.app, digestCrop}, 'reference');
      await trialEvidence.report('comparison', {...observed, reference: {state, artifact}});
      verifyState(state, probe.actual, 0);
      verifyFallback(state, fallback.initial);
      verifyFallback(state, fallback.returned);
    },
    digestCrop
  );
}
