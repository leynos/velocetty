/**
 * @file Retain the first successful renderer acquisition following simulated loss.
 * A later screenshot can confirm recovery but cannot timestamp the transition.
 */
import type {Page} from 'playwright';
import {readMounted, type Mounted} from './pool-mounted';
import {installPaneInstrumentation, type PaneInstrumentationOptions} from './pool-instrumentation';

export type Acquisition = {uid: string; failedAt: number; acquiredAt: number};

/** Example: attaching at 499 ms and sampling at 550 ms still records the early 499 ms entry. */
export function watchAcquisition(mounted: Mounted[], uid: string, now: () => number = Date.now) {
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid}, now});
  return {
    read: (): Acquisition | null => instrumentation.read().acquisition,
    stop: instrumentation.stop
  };
}

/** Example: run the loss and recovery checks under one observer, even on screenshot failure. */
export async function withAcquisition(
  page: Page,
  uid: string,
  work: (read: () => Promise<Acquisition | null>) => Promise<void>
) {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    const observer = await mounted.evaluateHandle<
      ReturnType<typeof installPaneInstrumentation>,
      PaneInstrumentationOptions
    >(installPaneInstrumentation, {request: {kind: 'acquisition', uid}});
    try {
      await work(() => observer.evaluate((handle) => handle.read().acquisition));
    } finally {
      await observer.evaluate((handle) => handle.stop()).finally(() => observer.dispose());
    }
  } finally {
    await mounted.dispose();
  }
}
