/**
 * @file Retain the first successful renderer acquisition following simulated loss.
 * A later screenshot can confirm recovery but cannot timestamp the transition.
 */
import type {Page} from 'playwright';
import {readMounted, type Mounted} from './pool-mounted';
import {withDescriptorPatcher, type DescriptorPatcher} from './pool-descriptor-patch';

export type Acquisition = {uid: string; failedAt: number; acquiredAt: number};
type AcquisitionState = {acquisition: Acquisition | null};

/** Example: attaching at 499 ms and sampling at 550 ms still records the early 499 ms entry. */
export function watchAcquisition(
  mounted: Mounted[],
  {uid, patch, now = Date.now}: {uid: string; patch: DescriptorPatcher; now?: () => number}
) {
  const target = mounted.find((candidate) => candidate.props.uid === uid);
  if (!target) throw new Error('Missing pane for acquisition watch');
  const pane = target;

  const state: AcquisitionState = {acquisition: null};
  const ensure = pane.ensureWebGLRenderer;
  let active = true;

  const restore = patch(pane, 'ensureWebGLRenderer', function (this: Mounted, pool, intent) {
    const detached = !pane.webglAddon;
    const failedAt = pane.webglLastFailureAt;
    const acquiredAt = now();
    ensure.call(this, pool, intent);
    if (detached && pane.webglAddon) state.acquisition ??= {uid: pane.props.uid, failedAt, acquiredAt};
  });

  // Restore path: withAcquisition calls stop() in finally.
  // Coverage: pool-retry-intent.test.ts checks observer restoration.
  function stop() {
    if (!active) return;
    active = false;
    restore();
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
    await withDescriptorPatcher(page, async (patch) => {
      const observer = await mounted.evaluateHandle(watchAcquisition, {uid, patch});
      try {
        await work(() => observer.evaluate((handle) => handle.read()));
      } finally {
        try {
          await observer.evaluate((handle) => handle.stop());
        } finally {
          await observer.dispose();
        }
      }
    });
  } finally {
    await mounted.dispose();
  }
}
