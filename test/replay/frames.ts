/**
 * @file Bound compositor retries against the calibrated frame set.
 * presentation.ts keeps the first frame for diagnosis and retries only until one of the calibrated signatures appears.
 */
import {digest} from './digest';
/** Treat every calibrated picture as current when counting delayed frames. */
export const isDelayedFrame = (hash: string, accepted: readonly string[]) => !accepted.includes(hash);

export const maximumFrameReads = 12;
const needsAnotherFrame = (image: Buffer, accepted: readonly string[], attempts: number) =>
  attempts < maximumFrameReads && isDelayedFrame(digest(image), accepted);

/** Example: two stale reads followed by a current frame require three attempts. */
export async function captureUntilCurrent(
  read: () => Promise<Buffer>,
  accepted: readonly string[],
  beforeCapture?: () => Promise<void>
) {
  await beforeCapture?.();
  const first = await read();
  const delayed = isDelayedFrame(digest(first), accepted);
  let latest = first;
  let attempts = 1;
  // A parser-complete buffer can still be waiting for a compositor frame.
  // Keep the exact pixel oracle and bound the observation window.
  while (needsAnotherFrame(latest, accepted, attempts)) {
    await beforeCapture?.();
    latest = await read();
    attempts += 1;
  }
  return {first, latest, delayed, attempts, picture: digest(latest)};
}
