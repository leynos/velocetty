/** @file Repeat verified visible checkpoints and measure timing and memory per cycle. */
import {captureAndRetainPass} from './replay-visible';
import type {Pass} from './replay-passes';
import {metadata} from './metrics';
import {resetProbe} from './probe';
import {repeatSoak, soakCycle} from './soak';
import {verify, assertFinalSentinel} from './compare';
import baseline from './baseline.json';
import manifest from './fixtures/synthetic-v1/manifest.json';

export async function runSoak({session, soakDurationMs, evidence}: Pass) {
  const {page, app, rendererUtilsPath, lang} = session;
  await evidence.startSoak();
  const cycle = soakCycle({
    reset: () => resetProbe(page),
    capture: () => captureAndRetainPass(session, evidence),
    verify: (samples) => verify(samples, baseline),
    sentinel: (last) => assertFinalSentinel(last.state, manifest.finalSentinel),
    measure: async (samples, last, elapsed) => {
      const metrics = await metadata(app, {rendererUtilsPath, lang});
      return {
        elapsed,
        lag: last.state.writes.map((sample) => sample.lag),
        frames: last.state.frames,
        memory: metrics.memory,
        delayed: samples.filter((sample) => sample.delayed).map((sample) => sample.id),
        pictures: samples.map((sample) => sample.picture)
      };
    }
  });
  await repeatSoak(session.now, soakDurationMs, cycle, evidence.soak);
}
