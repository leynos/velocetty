/** @file Classify each returning palette frame and retain the partial poll if capture or persistence fails. */
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {pollForStableFinal} from './filmstrip-capture';
import {requireControl, type Frame, type JournalledCapture, type Reading} from './palette-policy';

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
  {
    startedAtMs,
    persist,
    sink
  }: {
    sink: {samples: RestoreSample[]};
    startedAtMs: number;
    persist: (sample: RestoreSample, picture: Buffer) => Promise<void>;
  }
): Promise<RecordedRestoration> {
  const {samples} = sink;
  const capture = async () => {
    const {reading, journalled} = await captureAndJournal(
      samples.length === 0 ? 'restored-first' : `restored-${samples.length + 1}`
    );
    const sample = {
      ...reading,
      captureCompletedAtMs: reading.captureCompletedAtMs - startedAtMs,
      comparison: compareRestore(expected, reading)
    } as const;
    // Include the classified reading even when its sidecar write fails.
    samples.push(sample);
    await persist(sample, journalled.picture);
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
