/**
 * @file Poll timed screenshots until a stable final filmstrip frame or deadline.
 * synchronized.ts supplies the real capture and text predicates; the generic
 * poller keeps retry timing independently unit-testable without Playwright.
 */
export type TimedCapture = {hash: string; captureCompletedAtMs: number};
export type FinalCaptureResult<T extends TimedCapture> = {
  frame: T;
  finalFrameObserved: boolean;
  firstMatchingFrame: T | null;
};

/** Example: require two matching B captures to distinguish a stable final frame from a transient. */
export async function pollForStableFinal<T extends TimedCapture>(
  capture: () => Promise<T>,
  isFinal: (frame: T) => boolean,
  deadlineAtMs: number
): Promise<FinalCaptureResult<T>> {
  let firstMatchingFrame: T | null = null;
  let previousFinalHash: string | undefined;
  for (;;) {
    const frame = await capture();
    const matchesFinal = isFinal(frame);
    if (matchesFinal && firstMatchingFrame === null) firstMatchingFrame = frame;
    if (frame.captureCompletedAtMs >= deadlineAtMs) {
      return {frame, finalFrameObserved: false, firstMatchingFrame};
    }
    if (matchesFinal && frame.hash === previousFinalHash) {
      return {frame, finalFrameObserved: true, firstMatchingFrame};
    }
    previousFinalHash = matchesFinal ? frame.hash : undefined;
  }
}
