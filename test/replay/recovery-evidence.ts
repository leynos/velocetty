/** @file Persist a bounded recovery journal independently of the final comparison in recovery.ts. */
import {rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {RecoveryMode} from './surfaces';

export type Sample = {hash: string; elapsed: number; image: Buffer};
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
  const sample = async ({hash, elapsed, image: data}: Sample) => {
    if (samples.length >= 8) throw new Error('Recovery sample limit exceeded');
    await image(`-sample-${samples.length}`, data);
    samples.push({hash, elapsed});
    await stage('restore');
  };
  return {stage, sample, image};
}
