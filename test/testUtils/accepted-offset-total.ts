/** @file Unwraps accepted output offsets in tests that exercise valid writes. */
import type {OffsetDecision} from '@shared/offset-policy';

/** Example: acceptedOffsetTotal({kind: 'accepted', total: 3}) returns 3. */
export function acceptedOffsetTotal(decision: OffsetDecision): number {
  if (decision.kind !== 'accepted') throw new Error(`Expected accepted offset, received ${decision.reason}`);
  return decision.total;
}
