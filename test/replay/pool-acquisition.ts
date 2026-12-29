/**
 * @file Retain the first successful renderer acquisition following simulated loss.
 * A later screenshot can confirm recovery but cannot timestamp the transition.
 */
import type {Page} from 'playwright';
import {readMounted, type Mounted} from './pool-mounted';

export type Acquisition = {uid: string; failedAt: number; acquiredAt: number};

/** Example: attaching at 499 ms and sampling at 550 ms still records the early 499 ms entry. */
export function watchAcquisition(mounted: Mounted[], uid: string, now: () => number = Date.now) {
  const target = mounted.find((pane) => pane.props.uid === uid);
  if (!target) throw new Error('Missing acquisition target');
  const original = target.ensureWebGLRenderer;
  const previous = Object.getOwnPropertyDescriptor(target, 'ensureWebGLRenderer');
  let event: Acquisition | null = null;
  target.ensureWebGLRenderer = (pool, intent) => {
    const detached = !target.webglAddon;
    const failedAt = target.webglLastFailureAt;
    // The synchronous call acquires the slot before loading the add-on. Timestamp
    // entry so slow initialisation cannot mask an early attempt that succeeded.
    const acquiredAt = now();
    original.call(target, pool, intent);
    // A failed initialisation detaches the add-on before returning.
    if (detached && target.webglAddon) event ??= {uid, failedAt, acquiredAt};
  };
  return {
    read: (): Acquisition | null => event,
    stop: () => {
      if (previous) Object.defineProperty(target, 'ensureWebGLRenderer', previous);
      else Reflect.deleteProperty(target, 'ensureWebGLRenderer');
    }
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
    const observer = await mounted.evaluateHandle(watchAcquisition, uid);
    try {
      await work(() => observer.evaluate((handle) => handle.read()));
    } finally {
      await observer.evaluate((handle) => handle.stop()).finally(() => observer.dispose());
    }
  } finally {
    await mounted.dispose();
  }
}
