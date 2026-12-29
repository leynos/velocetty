/** @file Classify delivered image hashes independently of parser callbacks and onRender events. */
/** Example: two identical compositor callbacks count as one distinct delivered frame. */
export function delivery(references: readonly string[], captured: readonly string[]) {
  const indices = new Map(references.map((hash, index) => [hash, index]));
  if (indices.size !== references.length) throw new Error('Indistinguishable reference frames');
  const matched = captured.map((hash) => indices.get(hash) ?? null);
  const unique = new Set(matched.filter((index) => index !== null));
  return {
    matched,
    distinct: unique.size,
    missing: references.flatMap((_, index) => (unique.has(index) ? [] : [index]))
  };
}

/** Example: xterm 6 must keep the previous image while the new caption is pending. */
export function checkAtomic(before: string, partial: string, after: string, strict: boolean) {
  if (after === before) throw new Error('Final picture did not change');
  if (strict && partial !== before) throw new Error('Exposed a partial synchronized frame');
}
