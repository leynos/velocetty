/** @file Seed real channel state for tests that cannot allocate petabytes of output. */
import type {SessionOutputRouter} from '../../app/session-output-router';

/** Example: seedProducedOffset(router, uid, limit) models a fully acknowledged session. */
export function seedProducedOffset(router: SessionOutputRouter, uid: string, offset: number) {
  const channel = router['channels'].get(uid);
  if (!channel) throw new Error('Cannot seed a missing output channel');
  const flow = channel['flow'];
  flow['producedBytes'] = offset;
  flow['acknowledgedBytes'] = offset;
  return () => flow['producedBytes'];
}
