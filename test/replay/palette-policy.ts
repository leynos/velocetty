/** @file Validate indexed cell attributes and colours against the reference and fixed controls. */
import assert from 'node:assert/strict';

export type SamplingFailure = 'invalid-size' | 'control-absent' | 'control-clipped';
export type PaletteCell = Readonly<{
  chars: string;
  background: number;
  foreground: number;
  bold: boolean;
  inverse: boolean;
  isBgPalette: boolean;
  isFgPalette: boolean;
  isBgRGB: boolean;
}>;

export type Frame = {cells: PaletteCell[]; pixels: number[][]};
export type PaletteCells = Pick<Frame, 'cells'> & {cellWidth: number};
type RawReading = PaletteCells & {id: string; hash: string; captureCompletedAtMs: number};
type FailedReading = RawReading & {pixels: null; reason: SamplingFailure};
export type Reading = (RawReading & {pixels: number[][]}) | FailedReading;
export type RawCapture = Readonly<{reading: RawReading; picture: Buffer}>;
export type JournalledCapture = Readonly<{reading: Reading; journalled: RawCapture}>;

/** Retain the same diagnostic for both the checkpoint file and the final report. */
export class MissingControl extends Error {
  constructor(readonly reading: FailedReading) {
    super(`Missing true-colour control (${reading.reason}) at ${reading.id}`);
    this.name = 'MissingControl';
  }
}

/** Example: an absent control cannot serve as a reference colour. */
export function requireControl(reading: Reading) {
  if (reading.pixels === null) throw new MissingControl(reading);
  return {cells: reading.cells, pixels: reading.pixels};
}

/** Example: retainSample saves the missing control and its image hash before rejecting the frame. */
export async function retainSample(reading: Reading, save: (reading: Reading) => Promise<void>) {
  await save(reading);
  return requireControl(reading);
}

/** Example: a frame retaining the old palette fails even if every cell matches. */
export function verifyPalette(reference: Frame, frame: Frame, colour: number[]) {
  assert.deepEqual(frame.cells, reference.cells);
  assert.deepEqual(frame.pixels.slice(0, 3), [colour, colour, colour]);
  assert.deepEqual(frame.pixels.slice(3), reference.pixels.slice(3));
}

/** Example: reject an incorrectly indexed image even if its current colours match. */
export function verifyReference(frame: Frame) {
  const green = [0, 215, 135];
  assert.deepEqual(frame.pixels, [green, green, green, [0, 0, 0], [16, 32, 48]]);
  const blank: PaletteCell = {
    chars: ' ',
    background: -1,
    foreground: -1,
    bold: false,
    inverse: false,
    isBgPalette: false,
    isFgPalette: false,
    isBgRGB: false
  };
  const indexed = {...blank, background: 42, isBgPalette: true};
  assert.deepEqual(frame.cells, [
    indexed,
    {...indexed, bold: true},
    {...blank, foreground: 42, inverse: true, isFgPalette: true},
    blank,
    {...blank, background: 1_056_816, isBgRGB: true}
  ]);
}
