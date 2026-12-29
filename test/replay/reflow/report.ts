/**
 * @file Store an observation history independently of the PTY and browser.
 * run.ts checks the returned status after the report and picture have been saved.
 */
import type {Evidence, Status} from './evidence';
import type {Observation, Step} from './observation';
import type {Probe} from '../launch';

type Identity = Pick<Probe, 'revision' | 'actual' | 'build'> & {
  cycles: number;
  webGLRendererMaxContexts: number;
  fixtureDigest: string;
};

function sampleStatus(ptyError: string | null, differences: readonly string[]): Status {
  if (ptyError) return 'pty-failed';
  return differences.length > 0 ? 'mismatch' : 'running';
}

/** Example: a failed size wait persists the expected and observed sizes even in stress mode. */
export function createReport(evidence: Evidence, identity: Identity) {
  const samples: unknown[] = [];
  let notifications = '';
  const persist = async (step: Step, observed: Observation, differences: string[]) => {
    const {notifications: log, ...sample} = observed;
    notifications = log;
    const status = sampleStatus(observed.ptyError, differences);
    const name = `${String(step.cycle).padStart(2, '0')}-${step.phase}-${step.id}.png`;
    const picture = identity.cycles === 1 || differences.length > 0 ? name : null;
    samples.push({...step, ...sample, picture, differences});
    await evidence.report({...identity, status, notifications, samples});
    if (picture) await evidence.image(picture);
    return status;
  };
  return {
    persist,
    pass: (beforeDrag: unknown) => evidence.report({...identity, status: 'pass', beforeDrag, notifications, samples}),
    splitterFailed: async (error: unknown) => {
      await evidence.report({...identity, status: 'splitter-failed', error: String(error), notifications, samples});
      await evidence.image('splitter-failed.png').catch(() => {});
    },
    count: () => samples.length
  };
}
