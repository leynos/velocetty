/**
 * @file Retain the first successful renderer acquisition following simulated loss.
 * A later screenshot can confirm recovery but cannot timestamp the transition.
 */
import type {Page} from 'playwright';
import {readMounted, type Mounted} from './pool-mounted';

export type Acquisition = {uid: string; failedAt: number; acquiredAt: number};
type AcquisitionState = {acquisition: Acquisition | null};

/** Example: attaching at 499 ms and sampling at 550 ms still records the early 499 ms entry. */
export function watchAcquisition(mounted: Mounted[], uid: string, now: () => number = Date.now) {
  const target = mounted.find((candidate) => candidate.props.uid === uid);
  if (!target) throw new Error('Missing pane for acquisition watch');
  const pane = target;

  const state: AcquisitionState = {acquisition: null};
  const descriptor = Object.getOwnPropertyDescriptor(pane, 'ensureWebGLRenderer');
  const ensure = pane.ensureWebGLRenderer;
  let active = true;

  pane.ensureWebGLRenderer = function (pool, intent) {
    const detached = !pane.webglAddon;
    const failedAt = pane.webglLastFailureAt;
    const acquiredAt = now();
    ensure.call(this, pool, intent);
    if (detached && pane.webglAddon) state.acquisition ??= {uid: pane.props.uid, failedAt, acquiredAt};
  };

  // Restore path: withAcquisition calls stop() in finally.
  // Coverage: pool-retry-intent.test.ts checks observer restoration.
  function stop() {
    if (!active) return;
    active = false;
    if (descriptor) Object.defineProperty(pane, 'ensureWebGLRenderer', descriptor);
    else Reflect.deleteProperty(pane, 'ensureWebGLRenderer');
  }

  return {
    read: (): Acquisition | null => state.acquisition,
    stop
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
    const observer = await mounted.evaluateHandle<ReturnType<typeof watchAcquisition>, string>(watchAcquisition, uid);
    try {
      await work(() => observer.evaluate((handle) => handle.read()));
    } finally {
      await observer.evaluate((handle) => handle.stop()).finally(() => observer.dispose());
    }
  } finally {
    await mounted.dispose();
  }
}
