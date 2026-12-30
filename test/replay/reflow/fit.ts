/**
 * @file Bound the wait for quiet pane geometry during the reflow replay.
 * A renderer change can keep restarting the shared fit debounce indefinitely.
 */

/** For example, report an unstable pane after refocus even if the page never resolves the fit promise. */
export async function boundFit(phase: string, fit: () => Promise<void>, timeoutMs = 10_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Pane fit did not settle ${phase} within ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([fit(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
