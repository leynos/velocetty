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

type ReferenceOptions = Readonly<{trialEvidence: AtlasEvidence; digestCrop?: CropDigest}>;

const defaultCropDigest: CropDigest = (crop) => digest(crop);

/** Example: compareReference checks an independent WebGL-disabled split against both fallback captures. */
export async function compareReference(
  probe: TrialProbe,
  evidence: AtlasEvidence,
  observed: Turnover,
  {trialEvidence, digestCrop = defaultCropDigest}: ReferenceOptions
) {
  const {fallback, artifact} = observed;
  if (!fallback || artifact !== probe.build.artifact.sha256) throw new Error('Missing matching fallback trial');
  await prepareWindowForMeasurement(probe, false);
  await observe(
    probe,
    evidence,
    async (trial) => {
      await evidence.report('build', probe.build);
      await openSplit(probe.page);
      // A fresh DOM pane may fit a different grid, so transfer measured dimensions.
      await matchGrid(probe.page, fallback.initial);
      await paint(probe.page, glyphCycle().start);
      const state = await captureSplitAndPersist({...trial, app: probe.app, digestCrop}, 'reference');
      await trialEvidence.report('comparison', {...observed, reference: {state, artifact}});
      verifyState(state, probe.actual, 0);
      verifyFallback(state, fallback.initial);
      verifyFallback(state, fallback.returned);
    },
    digestCrop
  );
}
