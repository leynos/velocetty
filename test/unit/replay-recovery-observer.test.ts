/**
 * @file Verify the recovery observer preserves evidence order and failures.
 * Fake journals exercise `recovery-observer.ts` so the recovery driver can
 * retain stage and context observations without hiding journal errors.
 */
import {expect, test} from 'bun:test';
import {createRecoveryObserver, type RecoveryJournal} from '../replay/recovery-observer';
import type {ContextJournal} from '../replay/recovery-evidence';

const context: ContextJournal = {initial: () => {}, delivery: () => {}, restore: () => {}, pair: () => {}};

test('one recovery observer routes stages, samples, images and reports in call order', async () => {
  const calls: unknown[][] = [];
  const journal: RecoveryJournal = {
    stage: async (stage, details) => {
      calls.push(['stage', stage, details]);
    },
    sample: async (sample) => {
      calls.push(['sample', sample.hash, sample.elapsed]);
    },
    image: async (suffix, image) => {
      calls.push(['image', suffix, image.toString('utf8')]);
    },
    report: async (report) => {
      calls.push(['report', report]);
    }
  };
  const observe = createRecoveryObserver(journal, context);

  await observe({type: 'stage', stage: 'restore'});
  await observe({type: 'sample', sample: {hash: 'frame-hash', elapsed: 12, image: Buffer.from('frame')}});
  await observe({type: 'image', suffix: '-reference', image: Buffer.from('reference-frame')});
  await observe({type: 'report', report: {mode: 'hidden'}});

  expect(calls).toEqual([
    ['stage', 'restore', undefined],
    ['sample', 'frame-hash', 12],
    ['image', '-reference', 'reference-frame'],
    ['report', {mode: 'hidden'}]
  ]);
});

test('recovery observer keeps journal failures visible to the driver', async () => {
  const journal: RecoveryJournal = {
    stage: async () => {},
    sample: async () => {},
    image: async () => {
      throw new Error('image write failed');
    },
    report: async () => {}
  };

  await expect(
    createRecoveryObserver(journal, context)({type: 'image', suffix: '', image: Buffer.alloc(0)})
  ).rejects.toThrow('image write failed');
});
