/**
 * @file Compare returning palette frames and apply the stability deadline through filmstrip-capture.
 * A capture port supplies classified readings. The poll has no filesystem or browser dependencies.
 */
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {pollForStableFinal, type FinalCaptureResult} from './filmstrip-capture';
import {requireControl, type Frame, type Reading, type JournalledCapture, type MissingControl} from './palette-policy';

const restoreDeadlineMs = 1000;

// Cell identity takes priority over pixels when both have changed.
/** Example: a blank control with unchanged palette indices gives missing-control. */
export function compareRestore(expected: Frame, reading: Reading) {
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

/** A failed capture or write still leaves the replay with all classified readings. */
export class InterruptedRestore extends Error {
  constructor(
    readonly samples: RestoreSample[],
    cause: unknown
  ) {
    super(`Palette restoration interrupted: ${String(cause)}`, {cause});
    this.name = 'InterruptedRestore';
  }
}

export type Evidence = {
  reference?: Frame;
  samplingFailure?: MissingControl['reading'];
  results: {red: Frame; blue: Frame}[];
  checkpoints: Record<string, Frame>;
  restoration: RecordedRestoration | {interrupted: true; samples: RestoreSample[]};
};

export type RecordRestore = (
  captureAndJournal: (id: string) => Promise<JournalledCapture>,
  expected: Frame,
  options: {startedAtMs: number; persist: (sample: RestoreSample, picture: Buffer) => Promise<void>}
) => Promise<RecordedRestoration>;

/** Example: normalize a capture at 1040 ms to 40 ms after the pane returned. */
export function classifyRestore(expected: Frame, reading: Reading, startedAtMs: number): RestoreSample {
  return {
    ...reading,
    captureCompletedAtMs: reading.captureCompletedAtMs - startedAtMs,
    comparison: compareRestore(expected, reading)
  };
}

/** Example: two consecutive matching blue captures establish a stable restoration. */
export function pollPaletteRestore(capture: () => Promise<RestoreSample>): Promise<FinalCaptureResult<RestoreSample>> {
  return pollForStableFinal(capture, (sample) => sample.comparison === 'current', restoreDeadlineMs);
}

/** Example: an initially blank pane can still reach a stable pair within the deadline. */
export function restoreReport(
  result: FinalCaptureResult<RestoreSample>,
  samples: RestoreSample[]
): RecordedRestoration {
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
