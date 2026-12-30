/** @file Poll asynchronous observations for replay and Electron checks. */
import {setTimeout as sleep} from 'node:timers/promises';

/** Example: await waitForCondition(isReady, 5000, 'Renderer did not start'). */
export const waitForCondition = async (condition: () => Promise<boolean>, timeout: number, message: string) => {
  const deadline = performance.now() + timeout;
  const expired = new Error(message);
  // A Playwright observation can remain pending even after the renderer
  // stops responding. One deadline covers both observations and polling.
  const limit = Promise.withResolvers<never>();
  const timer = setTimeout(() => limit.reject(expired), timeout);
  try {
    while (performance.now() < deadline) {
      const ready = await Promise.race([condition(), limit.promise]);
      if (performance.now() >= deadline) break;
      if (ready) return;
      await Promise.race([sleep(25), limit.promise]);
    }
    throw expired;
  } finally {
    clearTimeout(timer);
  }
};
