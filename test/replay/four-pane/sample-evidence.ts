/** @file Persist pane crops and scheduled JSONL records through a folder-bound evidence port. */
import {appendFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {SampleRecord} from './schedule';

export type SampleEvidence = Readonly<{
  writeCaptureEvidence: (label: string, images: readonly Buffer[]) => Promise<string[]>;
  writeSample: (record: SampleRecord) => Promise<void>;
}>;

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
    writeSample: (record) => appendFile(path.join(folder, 'samples.jsonl'), `${JSON.stringify(record)}\n`)
  };
}
