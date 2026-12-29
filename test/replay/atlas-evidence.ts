/**
 * @file Persist the in-memory glyph measurements under the operator's output directory.
 * atlas.ts supplies this adapter to the trial. Binary and text ports from
 * filmstrip-persistence.ts keep file naming testable without touching disk.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {BinaryFileWriter, TextFileWriter} from './filmstrip-persistence';

type Writers = Readonly<{binary: BinaryFileWriter; text: TextFileWriter}>;

const disk: Writers = {binary: writeFile, text: writeFile};

/** Example: atlasEvidence(dir).png('stale', image) saves the negative control as stale.png. */
export function atlasEvidence(destination: string, writers: Writers = disk) {
  return {
    png: (name: string, bytes: Buffer) => writers.binary(path.join(destination, `${name}.png`), bytes),
    report: <T>(name: string, data: T) => writers.text(path.join(destination, `${name}.json`), JSON.stringify(data)),
    trace: (name: string, bytes: Buffer) => writers.binary(path.join(destination, `${name}.ansi`), bytes)
  };
}

export type AtlasEvidence = ReturnType<typeof atlasEvidence>;
