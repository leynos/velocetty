/** @file Checked access to array entries required by test fixtures. */

/**
 * Returns a required fixture entry and fails at the missing index.
 *
 * @example
 * requiredAt(['first'], 0); // 'first'
 */
export const requiredAt = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`Expected fixture entry at index ${index}`);
  return item;
};
