/** @file Pair mounted and main-process observations before any reference replay changes the pane. */
type Contexts = {contexts: {current: number; peak: number}; unownedWebGL: number};
export type Pair = {mounted: number; reported: number; unownedWebGL: number};

/** Example: repeated disagreement is stable evidence, whereas fluctuating counts invalidate the comparison. */
export async function settledContexts<T extends Contexts>(
  read: () => Promise<[number, T]>,
  pause: () => Promise<void>,
  pairs: Pair[] = []
) {
  let consecutive = 0;
  for (let attempt = 0; attempt < 12; attempt++) {
    await pause();
    const [mounted, environment] = await read();
    const pair = {mounted, reported: environment.contexts.current, unownedWebGL: environment.unownedWebGL};
    const last = pairs.at(-1);
    const unchanged =
      last?.mounted === mounted && last.reported === pair.reported && last.unownedWebGL === pair.unownedWebGL;
    consecutive = unchanged ? consecutive + 1 : 1;
    pairs.push(pair);
    if (consecutive === 3) return {pairs, environment, restoredContexts: mounted};
  }
  throw new Error('Context observations did not settle');
}
