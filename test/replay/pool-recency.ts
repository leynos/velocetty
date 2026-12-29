/**
 * @file Verify LRU eviction through an injected renderer-request seam.
 *
 * `runRecencyChallenge` installs the shared browser instrumentation, then passes
 * its explicit eligibility query and one-shot renderer command. The command
 * makes live changes; `verifyRecency` is a read-only verdict over captured
 * membership and attached renderer IDs.
 */
import assert from 'node:assert/strict';
import type {JSHandle, Page} from 'playwright';
import {clock} from '../../lib/utils/clock';
import {readMounted, type Mounted} from './pool-mounted';
import {installPoolCapture, type RendererRequestPorts} from './pool-instrumentation';
import {installPassiveRetry, verifyPassiveRetry, type PassiveRetry} from './pool-passive-retry';
import {withDescriptorPatcher, type DescriptorPatcher} from './pool-descriptor-patch';
import type {waitForCondition} from '../testUtils/wait-for-condition';

export type Recency = {
  refreshed: string;
  newest: string;
  contender: string;
  released: boolean;
  reinserted: boolean;
  passive: PassiveRetry;
  members: string[];
  attached: string[];
};

type InstrumentedChallenge = {
  instrumentation: {uid: string; ports: RendererRequestPorts};
  passiveRetry: ReturnType<typeof installPassiveRetry>;
};

export type RecencyParticipants = {
  older: string;
  newer: string;
  contender: string;
};

/** Example: read the two live owners and a visible contender before any renderer command. */
export function eligibleRecencyParticipants(mounted: Mounted[]): RecencyParticipants | undefined {
  const owners = mounted.filter((pane) => pane.webglAddon);
  if (owners.length !== 2) return;
  const [older, newer] = owners;
  const contender = mounted.find((pane) => !pane.webglAddon);
  if (!contender) return;
  if (!newer.isPaneVisible() || !contender.isPaneVisible()) return;
  return {older: older.props.uid, newer: newer.props.uid, contender: contender.props.uid};
}

type RecencyCommand = InstrumentedChallenge & {participants: RecencyParticipants};

/** Example: verify the stale-owner snapshot, then execute detach, reacquisition and synchronisation once. */
export function performRecencyChallenge(
  mounted: Mounted[],
  {participants, instrumentation, passiveRetry}: RecencyCommand
) {
  // Playwright serializes this callback without its module scope.
  const {ports: injected} = instrumentation;
  const owners = mounted.filter((pane) => pane.webglAddon);
  if (owners.length !== 2) return;
  const [older, newer] = owners;
  const contender = mounted
    .filter((pane) => !pane.webglAddon)
    .find((pane) => pane.props.uid === participants.contender);
  if (!contender) return;
  if (instrumentation.uid !== participants.newer) return;
  if (older.props.uid !== participants.older) return;
  if (newer.props.uid !== participants.newer) return;
  function ownerIds(included: (pane: Mounted) => boolean) {
    return Array.from(
      mounted.filter((pane) => included(pane)),
      (pane) => pane.props.uid
    );
  }

  // This owner sync is a command and runs only after the read-only eligibility wait.
  const pool = injected.synchronizeOwnerAndReadPool(newer);
  if (!pool) throw new Error('Pool capture failed after owner synchronization');

  const command = passiveRetry.trigger(contender, pool);
  const passive = passiveRetry.read(command);

  injected.detach(newer);
  const released = !pool.has(newer.props.uid);
  injected.requestAcquisition(newer, pool);
  const reinserted = pool.has(newer.props.uid);
  injected.synchronize(older);
  injected.requestAcquisition(contender, pool);
  return {
    refreshed: older.props.uid,
    newest: newer.props.uid,
    contender: contender.props.uid,
    released,
    reinserted,
    passive,
    members: ownerIds((pane) => pool.has(pane.props.uid)),
    attached: ownerIds((pane) => Boolean(pane.webglAddon))
  };
}

/** Example: compose the participant query and one-shot command for unit/property callers. */
export function forceRecencyChallenge(mounted: Mounted[], challenge: InstrumentedChallenge) {
  const participants = eligibleRecencyParticipants(mounted);
  if (!participants) return;
  return performRecencyChallenge(mounted, {...challenge, participants});
}

async function tryRecencyChallenge(
  mounted: JSHandle<Mounted[]>,
  passiveRetry: JSHandle<ReturnType<typeof installPassiveRetry>>,
  patch: JSHandle<DescriptorPatcher>,
  participants: RecencyParticipants
) {
  const instrumentation = await mounted.evaluateHandle(installPoolCapture, {uid: participants.newer, patch});
  try {
    return await mounted.evaluate(performRecencyChallenge, {
      participants,
      instrumentation,
      passiveRetry
    });
  } finally {
    try {
      await instrumentation.evaluate((capture) => capture.stop());
    } finally {
      await instrumentation.dispose();
    }
  }
}

/** Example: poll read-only eligibility, then execute one challenge with a fresh owner capture. */
export async function runRecencyChallenge(
  page: Page,
  timeoutMs: number,
  wait: typeof waitForCondition,
  now: () => number = clock.now
) {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    return await withDescriptorPatcher(page, async (patch) => {
      const passiveRetry = await page.evaluateHandle(installPassiveRetry, {patch});
      try {
        const deadline = now() + timeoutMs;
        while (now() < deadline) {
          let participants: RecencyParticipants | undefined;
          await wait(
            async () => {
              participants = await mounted.evaluate(eligibleRecencyParticipants);
              return Boolean(participants);
            },
            deadline - now(),
            'No eligible recency challenge for pool pressure'
          );
          if (!participants) continue;
          const result = await tryRecencyChallenge(mounted, passiveRetry, patch, participants);
          if (result) return result;
        }
        assert.fail('No current recency owners remained before the challenge command');
      } finally {
        await passiveRetry.dispose();
      }
    });
  } finally {
    await mounted.dispose();
  }
}

/** For example, FIFO would drop the refreshed owner and leave the newest insertion in the pool. */
export function verifyRecency(result: Recency) {
  verifyPassiveRetry(result.passive);
  assert.ok(result.released, 'Could not release newer owner');
  assert.ok(result.reinserted, 'Could not reinsert newer owner');
  const expected = [result.refreshed, result.contender].toSorted();
  assert.equal(new Set([...expected, result.newest]).size, 3, 'Expected three distinct pane owners');
  assert.deepEqual(result.members.toSorted(), expected, 'Wrong eviction after a recency change');
  assert.deepEqual(result.attached.toSorted(), expected, 'Mounted renderers disagree with pool membership');
}
