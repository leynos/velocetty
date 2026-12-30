/**
 * @file Poll timed screenshots until a stable final filmstrip frame or deadline.
 * synchronized.ts supplies the real capture and text predicates; the generic
 * poller keeps retry timing independently unit-testable without Playwright.
 */
export type TimedCapture = {hash: string; captureCompletedAtMs: number};
export type FinalCaptureResult<T extends TimedCapture> =
  | {frame: T; finalFrameObserved: true; firstMatchingFrame: T}
  | {frame: T; finalFrameObserved: false; firstMatchingFrame: T | null};

/** Example: require two matching B captures to distinguish a stable final frame from a transient. */
export async function pollForStableFinal<T extends TimedCapture>(
  capture: () => Promise<T>,
  isFinal: (frame: T) => boolean,
  deadlineAtMs: number
): Promise<FinalCaptureResult<T>> {
  let candidate: T | null = null;
  for (;;) {
    const frame = await capture();
    const matches = isFinal(frame);
    // The first image bounds presentation. A second confirms stability
    // and may complete after the deadline, but cannot rescue a late first image.
    if (matches && candidate?.hash === frame.hash) {
      return {frame, finalFrameObserved: true, firstMatchingFrame: candidate};
    }
    candidate = matches ? frame : null;
    if (frame.captureCompletedAtMs >= deadlineAtMs) {
      return {frame, finalFrameObserved: false, firstMatchingFrame: candidate};
    }
  }
}
