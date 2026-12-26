/** @file Classify synchronized presentation by screenshot identity and elapsed time. */
export type Picture = {hash: string; elapsed: number};

/** Example: a visible intermediate clear exposes an incomplete synchronized update. */
export function classify([a, clear, partial, b]: Picture[]) {
  if (a.hash === b.hash) throw new Error('Missing final change');
  const exposed = [clear, partial].some((frame) => frame.hash !== a.hash);
  return {exposed, beforeTimeout: partial.elapsed < 1000};
}

/** Example: compare the unbracketed control against the bracketing run at the same geometry. */
export function verifyPair(control: Picture[], sync: Picture[], strict: boolean) {
  if (!classify(control).exposed) throw new Error('Insensitive positive control');
  if (control[0].hash !== sync[0].hash || control[3].hash !== sync[3].hash) throw new Error('Endpoints differ');
  const result = classify(sync);
  if (!strict) return result;
  requireAtomic(result);
  return result;
}

function requireAtomic(result: ReturnType<typeof classify>) {
  if (!result.beforeTimeout) throw new Error('Missed the synchronization window');
  if (result.exposed) throw new Error('Partial frame visible');
}
