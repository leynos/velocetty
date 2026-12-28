/**
 * @file Repeat verified visible checkpoints and measure each soak cycle.
 * `runReplay` supplies the pass session and duration; this adapter combines
 * checkpoint delivery with the timing and memory loop in `soak.ts`.
 */
import type {SoakPass} from './replay-passes';
import {deliverAndRetainPass} from './replay-checkpoints';
import {repeatSoak, soakCycle} from './soak';

export async function runSoak({session, soakDurationMs, evidence}: SoakPass) {
  const {page, app, rendererUtilsPath, lang} = session;
  await evidence.startSoak();
  const cycle = soakCycle({
    reset: () => session.commands.resetProbe(page),
    capture: () => deliverAndRetainPass(session, evidence, session.soak),
    verify: (samples) => session.soak.verify(samples, session.visible.references.baseline),
    sentinel: (last) => session.soak.assertFinalSentinel(last.state, session.visible.references.fixture.finalSentinel),
    measure: async (samples, last, elapsed) => {
      const metrics = await session.visible.reader.metadata(app, {rendererUtilsPath, lang});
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
