/**
 * @file Persist the screenshots and JSON artefacts produced by a filmstrip.
 * The capture module returns buffers and metadata; this adapter assigns stable
 * file names and writes them through injectable filesystem ports for tests.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {JsonObject, Picture} from './filmstrip';

export type CapturedFrame = Picture & Readonly<{text: string | null; png: Buffer}>;
export type PersistedFrame = Omit<CapturedFrame, 'png'> & Readonly<{file: string}>;
export type BinaryFileWriter = (file: string, content: Buffer) => Promise<void>;
export type TextFileWriter = (file: string, content: string) => Promise<void>;

const frameNames = ['a', 'clear', 'partial', 'b'] as const;

const writeBinaryFile: BinaryFileWriter = async (file, content) => {
  await writeFile(file, content);
};

const writeTextFile: TextFileWriter = async (file, content) => {
  await writeFile(file, content);
};

/** Example: persistFilmstripFrames writes one named PNG for each captured checkpoint. */
export async function persistFilmstripFrames(
  prefix: string,
  frames: readonly CapturedFrame[],
  write: BinaryFileWriter = writeBinaryFile
): Promise<PersistedFrame[]> {
  if (frames.length !== frameNames.length) throw new Error('Expected four captured filmstrip frames');
  const files = frames.map((_, index) => `${prefix}-${frameNames[index]}.png`);
  await Promise.all(
    frames.map((frame, index) => {
      const file = files.at(index);
      if (!file) throw new Error(`Missing screenshot path ${index}`);
      return write(file, frame.png);
    })
  );
  return frames.map(({png: _png, ...frame}, index) => {
    const file = files.at(index);
    if (!file) throw new Error(`Missing screenshot path ${index}`);
    return {...frame, file: path.basename(file)};
  });
}

/** Example: persistJsonReport writes a serializable report through the supplied text port. */
export async function persistJsonReport(
  file: string,
  report: JsonObject,
  write: TextFileWriter = writeTextFile
): Promise<void> {
  const serialized = JSON.stringify(report);
  await write(file, serialized);
}

/** Example: saveEndpoint('tab', reference) retains the positive and negative controls. */
export async function saveEndpoint(
  prefix: string,
  reference: {first: Buffer; withoutB: Buffer},
  write: BinaryFileWriter = writeBinaryFile
) {
  await write(`${prefix}-reference.png`, reference.first);
  await write(`${prefix}-without-b.png`, reference.withoutB);
}
