/**
 * @file Route typed recovery observations to the evidence journal.
 * The recovery driver reports stages, samples, images and summaries through
 * this adapter, which writes to the recovery and context journals supplied by
 * `recovery.ts`.
 */
import type {recoveryEvidence} from './recovery-evidence';
import type {ContextJournal} from './recovery-evidence';
import type {Sample} from './sample';
import type {Pair} from './settled-contexts';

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
  | Readonly<{type: 'report'; report: unknown}>
  | Readonly<{type: 'context'; channel: 'initial' | 'delivery' | 'restore'; count: number}>
  | Readonly<{type: 'pair'; pair: Pair}>;

type JournalObservation = Extract<RecoveryObservation, {type: 'stage' | 'sample' | 'image' | 'report'}>;
type ContextObservation = Extract<RecoveryObservation, {type: 'context' | 'pair'}>;

export type RecoveryObserver = {
  (observation: JournalObservation): Promise<void>;
  (observation: ContextObservation): void;
};
export type RecoveryJournal = ReturnType<typeof recoveryEvidence>;

/** Example: createRecoveryObserver(journal, context) routes evidence events to their owning adapters. */
export function createRecoveryObserver(journal: RecoveryJournal, context: ContextJournal): RecoveryObserver {
  function observe(observation: ContextObservation): void;
  function observe(observation: JournalObservation): Promise<void>;
  function observe(observation: RecoveryObservation): void | Promise<void> {
    switch (observation.type) {
      case 'stage': {
        return observation.details === undefined
          ? journal.stage(observation.stage)
          : journal.stage(observation.stage, observation.details);
      }
      case 'sample': {
        return journal.sample(observation.sample);
      }
      case 'image': {
        return journal.image(observation.suffix, observation.image);
      }
      case 'report': {
        return journal.report(observation.report);
      }
      case 'context': {
        context[observation.channel](observation.count);
        return;
      }
      case 'pair': {
        context.pair(observation.pair);
        return;
      }
    }
  }
  return observe;
}
