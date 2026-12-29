/** @file Persist pane crops and scheduled JSONL records through a folder-bound evidence port. */
import {appendFile, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {requireTransition} from './qualification';
import type {SampleRecord} from './schedule';

export type FailedTransitionSample = Readonly<{
  recordType: 'transition-failure';
  step: number;
  elapsed: number;
  transition?: Parameters<typeof requireTransition>[0];
  error: Readonly<{name: string; message: string}>;
}>;

export type SampleEvidence = Readonly<{
  writeCaptureEvidence: (label: string, images: readonly Buffer[]) => Promise<string[]>;
  writeSample: (record: SampleRecord | FailedTransitionSample) => Promise<void>;
  writeInputPair: (step: number, before: Buffer, after: Buffer) => Promise<void>;
  writeFailureFrame: (kind: 'checkpoint' | 'restore', name: string, png: Buffer) => Promise<void>;
  writeFailureReport: (kind: 'checkpoint' | 'restore', report: unknown) => Promise<void>;
}>;

const failureDirectory = {checkpoint: 'first-incomplete-checkpoint', restore: 'first-incomplete-restore'} as const;

/** Example: await sampleEvidence(folder).writeCaptureEvidence('initial', images) returns ordered SHA-256 hashes. */
export function sampleEvidence(folder: string): SampleEvidence {
  return {
    writeCaptureEvidence: (label, images) =>
      Promise.all(
        images.map(async (png, index) => {
          await writeFile(path.join(folder, `${label}-${index}.png`), png);
          return createHash('sha256').update(png).digest('hex');
        })
      ),
    writeSample: (record) => appendFile(path.join(folder, 'samples.jsonl'), `${JSON.stringify(record)}\n`),
    writeInputPair: async (step, before, after) => {
      await Promise.all([
        writeFile(path.join(folder, `input-${step}-before.png`), before),
        writeFile(path.join(folder, `input-${step}-after.png`), after)
      ]);
    },
    writeFailureFrame: async (kind, name, png) => {
      const directory = path.join(folder, failureDirectory[kind]);
      await mkdir(directory, {recursive: true});
      await writeFile(path.join(directory, name), png);
    },
    writeFailureReport: async (kind, report) => {
      const directory = path.join(folder, failureDirectory[kind]);
      await mkdir(directory, {recursive: true});
      await writeFile(path.join(directory, 'metadata.json'), `${JSON.stringify(report, null, 2)}\n`);
    }
  };
}

/** Example: persist a failed minimize transition before recovery starts. */
export async function persistTransitionFailure(
  writer: Pick<SampleEvidence, 'writeSample'>,
  input: Readonly<{step: number; elapsed: number; error: unknown; transition?: Parameters<typeof requireTransition>[0]}>
) {
  const error =
    input.error instanceof Error
      ? {name: input.error.name, message: input.error.message}
      : {name: 'UnknownError', message: String(input.error)};
  await writer.writeSample({recordType: 'transition-failure', ...input, error});
}

/** Example: preserve unchanged divider readings before rejecting the step. */
export async function validateRecordedTransition(
  writer: Pick<SampleEvidence, 'writeSample'>,
  input: Readonly<{step: number; elapsed: number; transition: Parameters<typeof requireTransition>[0]}>
) {
  try {
    requireTransition(input.transition);
  } catch (error) {
    await persistTransitionFailure(writer, {...input, error});
    throw error;
  }
}
