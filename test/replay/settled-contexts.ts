/**
 * @file Pair mounted and main-process observations before any reference replay changes the pane.
 * Recovery uses the settled readings to distinguish a stale registry entry from a second live renderer.
 */
type Contexts = {contexts: {current: number; peak: number}; unownedWebGL: number};
export type Pair = {mounted: number; reported: number; unownedWebGL: number};

function matches(last: Pair | undefined, pair: Pair) {
  return last?.mounted === pair.mounted && last.reported === pair.reported && last.unownedWebGL === pair.unownedWebGL;
}

/** Example: repeated disagreement is stable evidence, whereas fluctuating counts invalidate the comparison. */
export async function settledContexts<T extends Contexts>(
  read: () => Promise<[number, T]>,
  pause: () => Promise<void>,
  retain?: (pair: Pair) => void
) {
  const pairs: Pair[] = [];
  let consecutive = 0;
  for (let attempt = 0; attempt < 12; attempt++) {
    await pause();
    const [mounted, environment] = await read();
    const pair = {mounted, reported: environment.contexts.current, unownedWebGL: environment.unownedWebGL};
    consecutive = matches(pairs.at(-1), pair) ? consecutive + 1 : 1;
    pairs.push(pair);
    retain?.({...pair});
    if (consecutive === 3) return {pairs, environment, restoredContexts: mounted};
  }
  throw new Error('Context observations did not settle');
}
