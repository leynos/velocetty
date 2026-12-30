/**
 * @file Validate the changing kmug screens captured by notcurses.ts.
 * The notcurses-capture.test.ts suite checks geometry, timing and completion.
 */

export const notcursesSampleIntervalMs = 500;

export type NotcursesCaptureFrame = {
  elapsedMs: number;
  rows: string[];
};

export type NotcursesCapture = {
  selection: 'kmug';
  sampleIntervalMs: number;
  frames: NotcursesCaptureFrame[];
};

/** Example: repeated polls with the same screen leave one captured frame. */
export function appendDistinctFrame(frames: NotcursesCaptureFrame[], frame: NotcursesCaptureFrame): boolean {
  const previous = frames.at(-1);
  if (previous?.rows.length === frame.rows.length && previous.rows.every((row, index) => row === frame.rows[index])) {
    return false;
  }
  frames.push(frame);
  return true;
}

type Sampling = Readonly<{
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  readRows: () => Promise<string[]>;
  timeoutMs: number;
}>;

/** Example: timeoutMs 500 permits polls at 0 and 500 ms unless the first screen completes. */
export async function captureSequence({now, sleep, readRows, timeoutMs}: Sampling): Promise<NotcursesCapture> {
  const startedAt = now();
  const frames: NotcursesCapture['frames'] = [];
  while (now() - startedAt <= timeoutMs) {
    const rows = await readRows();
    appendDistinctFrame(frames, {elapsedMs: Math.round(now() - startedAt), rows});
    if (rows.some((line) => line.includes('BAUD-KMUG-DONE'))) break;
    await sleep(notcursesSampleIntervalMs);
  }
  return {selection: 'kmug', sampleIntervalMs: notcursesSampleIntervalMs, frames};
}

function validateFrame(frame: NotcursesCaptureFrame, previousElapsedMs: number) {
  if (!Number.isFinite(frame.elapsedMs)) throw new Error('Notcurses capture times must be ordered');
  if (frame.elapsedMs < previousElapsedMs) throw new Error('Notcurses capture times must be ordered');
  if (frame.rows.length !== 45) throw new Error('Notcurses capture must contain 45 text rows');
}

function validateFrameOrder(frames: NotcursesCaptureFrame[]) {
  let previousElapsedMs = -1;
  for (const frame of frames) {
    validateFrame(frame, previousElapsedMs);
    previousElapsedMs = frame.elapsedMs;
  }
}

function validateCaptureSettings(capture: NotcursesCapture) {
  if (capture.sampleIntervalMs !== notcursesSampleIntervalMs) {
    throw new Error('Unexpected Notcurses capture settings');
  }
  if (capture.frames.length < 3) throw new Error('Notcurses capture did not retain enough screen changes');
}

function validateCompletionMarker(frames: NotcursesCaptureFrame[]) {
  if (!frames.at(-1)?.rows.some((row) => row.includes('BAUD-KMUG-DONE'))) {
    throw new Error('Notcurses capture is missing its completion marker');
  }
}

/** Example: validateCapture rejects a capture that contains only an unchanged prompt. */
export function validateCapture(capture: NotcursesCapture): void {
  validateCaptureSettings(capture);
  validateFrameOrder(capture.frames);
  validateCompletionMarker(capture.frames);
}
