/** @file Keep clock boundary assertions separate from eventual presentation. */
export type Boundary = {before: boolean; after: boolean; next: boolean; closed: boolean};

/** Example: an abandoned frame should still be buffered at 999ms and released at 1001ms. */
export function checkBoundary({before, after, next, closed}: Boundary) {
  if (!before || after) throw new Error('Unexpected timeout boundary');
  if (!next || closed) throw new Error('Subsequent frame did not synchronize');
}

/** Example: the post-timeout picture must match an explicit unsynchronized repaint. */
export function checkProgress(first: string, recovered: string, reference: string) {
  if (first === reference || recovered !== reference) throw new Error('Missing visible recovery');
}
