/** @file Pure UID-based tab reordering used by both pointer and keyboard moves. */

/** The side of a target tab where the source should be inserted. */
export type TabMovePosition = 'before' | 'after';

/**
 * Moves one existing UID beside another, leaving invalid and unchanged moves
 * untouched. Resolving current UIDs on each call makes a stale gesture safe.
 *
 * @example
 * moveTabUid(['a', 'b', 'c'], 'c', 'a', 'before'); // ['c', 'a', 'b']
 */
export function moveTabUid<T extends string>(
  order: readonly T[],
  sourceUid: T,
  targetUid: T,
  position: TabMovePosition
): readonly T[] {
  const sourceIndex = order.indexOf(sourceUid);
  if (sourceIndex === -1 || sourceUid === targetUid) return order;
  if (!order.includes(targetUid)) return order;

  const remaining = order.filter((uid) => uid !== sourceUid);
  const targetIndex = remaining.indexOf(targetUid);
  const insertIndex = targetIndex + (position === 'after' ? 1 : 0);
  if (insertIndex === sourceIndex) return order;
  return [...remaining.slice(0, insertIndex), sourceUid, ...remaining.slice(insertIndex)];
}
