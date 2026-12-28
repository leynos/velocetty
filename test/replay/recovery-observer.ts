/** @file Adapt recovery observations to the bounded evidence journal. */
import type {recoveryEvidence} from './recovery-evidence';
import type {Sample} from './sample';

export type RecoveryStage =
  | 'hide'
  | 'delivery'
  | 'restore'
  | 'settled-capture'
  | 'telemetry'
  | 'reference'
  | 'comparison'
  | 'complete';

export type RecoveryObservation =
  | Readonly<{type: 'stage'; stage: RecoveryStage; details?: unknown}>
  | Readonly<{type: 'sample'; sample: Sample}>
  | Readonly<{type: 'image'; suffix: string; image: Buffer}>
  | Readonly<{type: 'report'; report: unknown}>;

export type RecoveryObserver = (observation: RecoveryObservation) => Promise<void>;
export type RecoveryJournal = ReturnType<typeof recoveryEvidence>;

/** Example: createRecoveryObserver(journal) routes each typed event to its matching journal operation. */
export function createRecoveryObserver(journal: RecoveryJournal): RecoveryObserver {
  return async (observation) => {
    switch (observation.type) {
      case 'stage': {
        await (observation.details === undefined
          ? journal.stage(observation.stage)
          : journal.stage(observation.stage, observation.details));
        return;
      }
      case 'sample': {
        await journal.sample(observation.sample);
        return;
      }
      case 'image': {
        await journal.image(observation.suffix, observation.image);
        return;
      }
      case 'report': {
        await journal.report(observation.report);
        return;
      }
    }
  };
}
