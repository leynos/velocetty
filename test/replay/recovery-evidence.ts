/**
 * @file Persist a bounded recovery journal independently of the final comparison in recovery.ts.
 * recovery.ts records each stage before moving on so a timeout still leaves a useful checkpoint.
 */
import {rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {RecoveryMode} from './surfaces';
import {retainCount, sampledPeak, type ContextSeries} from './pressure';
import type {Pair} from './settled-contexts';

const emptySeries = (): ContextSeries => ({counts: [], peak: 0, observations: 0});
type Observations = {initial?: number; delivery: ContextSeries; restore: ContextSeries; pairs: Pair[]};

import type {Sample} from './sample';
type Stage =
  | 'hide'
  | 'delivery'
  | 'restore'
  | 'settled-capture'
  | 'telemetry'
  | 'reference'
  | 'comparison'
  | 'complete';

/** Example: after a parser timeout the restore journal still names all completed crops. */
export function recoveryEvidence(destination: string, mode: RecoveryMode) {
  const samples: Omit<Sample, 'image'>[] = [];
  const progress = path.join(destination, `${mode}-progress.json`);
  const stage = async (name: Stage, details?: unknown) => {
    await writeFile(`${progress}.new`, JSON.stringify({mode, stage: name, samples, details}));
    await rename(`${progress}.new`, progress);
  };
  const image = async (suffix: string, data: Buffer) => writeFile(path.join(destination, `${mode}${suffix}.png`), data);
  const report = (value: unknown) => writeFile(path.join(destination, `${mode}.json`), JSON.stringify(value));
  const sample = async ({hash, elapsed, image: data}: Sample) => {
    if (samples.length >= 8) throw new Error('Recovery sample limit exceeded');
    await image(`-sample-${samples.length}`, data);
    samples.push({hash, elapsed});
    await stage('restore');
  };
  return {stage, sample, image, report};
}

export type ContextJournal = {
  initial: (count: number) => void;
  delivery: (count: number) => void;
  restore: (count: number) => void;
  pair: (value: Pair) => void;
};

/** Example: retainContextEvidence saves the latest bounded counts even when a parser timeout aborts recovery. */
export async function retainContextEvidence<T>(
  destination: string,
  mode: RecoveryMode,
  run: (journal: ContextJournal) => Promise<T>
) {
  const data: Observations = {delivery: emptySeries(), restore: emptySeries(), pairs: []};
  try {
    return await run({
      initial: (count) => {
        data.initial = count;
      },
      delivery: (count) => retainCount(data.delivery, count),
      restore: (count) => retainCount(data.restore, count),
      pair: (value) => {
        data.pairs.push(value);
      }
    });
  } catch (error) {
    // Keep this independent of concurrent image journal writes and off the measured path.
    const peak = sampledPeak(data.initial ?? 0, data.delivery.peak, data.restore.peak, data.pairs);
    try {
      await writeFile(path.join(destination, `${mode}-contexts.json`), JSON.stringify({...data, sampledPeak: peak}));
    } catch (error) {
      console.warn('Could not retain recovery context evidence', {mode}, error);
    }
    throw error;
  }
}
