/**
 * @file Verify indexed animation input, bitmap controls and stable return independently of Electron.
 * The filmstrip capture poller requires matching consecutive screenshots before reporting stability.
 */
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {pollForStableFinal} from './filmstrip-capture';

export type Frame = {cells: (number | string | boolean)[][]; pixels: number[][]};
export type Reading = Omit<Frame, 'pixels'> & {
  pixels: number[][] | null;
  id: string;
  hash: string;
  captureCompletedAtMs: number;
};

export type RawCapture = Readonly<{reading: Omit<Reading, 'pixels'>; picture: Buffer}>;
export type JournalledCapture = Readonly<{reading: Reading; journalled: RawCapture}>;

export const image =
  '\x1B[?25l\x1B[2J\x1B[H\x1B[48;5;42m \x1B[1m \x1B[0;7;38;5;42m \x1B[0m \x1B[48;2;16;32;48m \x1B[0m';
export const reset = '\x1B]104;42\x07\x1B]110\x07\x1B]111\x07\x1B[0m\x1B[?25h';
export const frames = ['\x1B]4;42;#cc2233\x07', '\x1B]4;42;#2255cc\x1B\\'];

function requireControl({cells, pixels}: Reading) {
  if (!pixels) throw new Error('Missing true-colour control');
  return {cells, pixels};
}

/** Example: retainSample saves the missing control and its image hash before rejecting the frame. */
export async function retainSample(reading: Reading, save: (reading: Reading) => Promise<void>) {
  await save(reading);
  return requireControl(reading);
}

const restoreDeadlineMs = 1000;

function compareRestore(expected: Frame, reading: Reading) {
  if (!isDeepStrictEqual(reading.cells, expected.cells)) return 'changed-cells';
  if (!reading.pixels) return 'missing-control';
  return isDeepStrictEqual(reading.pixels, expected.pixels) ? 'current' : 'changed-pixels';
}

export type RestoreSample = Reading & {comparison: ReturnType<typeof compareRestore>};
export type RecordedRestoration = {
  deadlineMs: number;
  firstFrameCurrent: boolean;
  delayed: boolean;
  stable: boolean;
  stableFromMs: number | null;
  samples: RestoreSample[];
};

/**
 * Record each classified sample from the returning pane without sending more input. For example, a blank
 * frame followed by two identical blue frames is delayed and then stable.
 */
export async function recordPaletteRestore(
  captureAndJournal: (id: string) => Promise<JournalledCapture>,
  expected: Frame,
  {startedAtMs, persist}: {startedAtMs: number; persist: (sample: RestoreSample, picture: Buffer) => Promise<void>}
): Promise<RecordedRestoration> {
  const samples: RestoreSample[] = [];
  const capture = async () => {
    const {reading, journalled} = await captureAndJournal(
      samples.length === 0 ? 'restored-first' : `restored-${samples.length + 1}`
    );
    const sample = {
      ...reading,
      captureCompletedAtMs: reading.captureCompletedAtMs - startedAtMs,
      comparison: compareRestore(expected, reading)
    } as const;
    await persist(sample, journalled.picture);
    samples.push(sample);
    return sample;
  };
  const result = await pollForStableFinal(capture, (frame) => frame.comparison === 'current', restoreDeadlineMs);
  return {
    deadlineMs: restoreDeadlineMs,
    firstFrameCurrent: samples[0].comparison === 'current',
    delayed: result.finalFrameObserved && result.firstMatchingFrame !== samples[0],
    stable: result.finalFrameObserved,
    stableFromMs: result.finalFrameObserved ? result.firstMatchingFrame.captureCompletedAtMs : null,
    samples
  };
}

/** Example: a permanently blank or stale pane cannot reach the reset checkpoint. */
export function requireStableRestore(observation: RecordedRestoration) {
  const last = observation.samples.at(-1);
  assert.ok(last, 'Missing restored palette frame');
  const frame = requireControl(last);
  assert.ok(observation.stable, `Palette did not stabilize within ${observation.deadlineMs} ms (${last.comparison})`);
  return frame;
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
  assert.deepEqual(frame.cells, [
    [' ', 42, -1, false, false, true, false, false],
    [' ', 42, -1, true, false, true, false, false],
    [' ', -1, 42, false, true, false, true, false],
    [' ', -1, -1, false, false, false, false, false],
    [' ', 1_056_816, -1, false, false, false, false, true]
  ]);
}

/** Example: paletteInput(1) pins the initial cells and one BEL and ST pair. */
export function paletteInput(passes: number) {
  return image + frames.join('').repeat(passes);
}

// Keep the animation digest independent of the cleanup performed by the driver.
/** Example: standaloneReplay(1) ends with default colours and a visible cursor. */
export function standaloneReplay(passes: number) {
  return paletteInput(passes) + reset;
}

function locateControl(bitmap: Buffer, width: number, control: Buffer) {
  const first = bitmap.indexOf(control);
  if (first === -1 || first % 4 !== 0) return null;
  const x = (first / 4) % width;
  let end = first;
  while (bitmap.subarray(end, end + 4).equals(control)) end += 4;
  const cellWidth = (end - first) / 4;
  if (x < 4 * cellWidth) return null;
  if (x + cellWidth > width) return null;
  return {first, x, cellWidth};
}

/** Example: sampleGrid locates column four in an Electron BGRA bitmap and reads all five centres. */
export function sampleGrid(bitmap: Buffer, width: number, height: number, control = Buffer.from([48, 32, 16, 255])) {
  if (width < 5 || height < 1) return null;
  if (bitmap.length !== width * height * 4 || control.length !== 4) return null;
  const location = locateControl(bitmap, width, control);
  if (!location) return null;
  const {first, x, cellWidth} = location;
  const y = Math.min(height - 1, Math.floor(first / 4 / width) + 2);
  return Array.from({length: 5}, (_, i) => {
    const offset = 4 * (width * y + Math.floor(x + (i - 3.5) * cellWidth));
    return [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]];
  });
}
