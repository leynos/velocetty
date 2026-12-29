/**
 * @file Verify bounded shell exit and visible progress in the surviving pane.
 * abandoned-update.ts supplies timing observations and screenshot hashes.
 * Reuse the progress checks from recovery-policy.ts without running Electron.
 */
import {strictEqual} from 'node:assert';
import {checkProgress, type Progress} from './recovery-policy';

type ExitTiming = Readonly<{
  originalDetached: boolean;
  remainingPanes: number;
  remainingTabs: number;
  origin: number | null;
  observedAt: number;
  elapsed: number | null;
}>;

/** Example: teardown observed at 999 ms proves exit before timeout, but 1,000 ms is too late. */
export function checkExitTiming({
  origin,
  observedAt,
  elapsed,
  originalDetached,
  remainingPanes,
  remainingTabs
}: ExitTiming) {
  strictEqual(originalDetached, true, 'Exiting terminal still attached');
  strictEqual(remainingPanes, 1, 'Expected one surviving pane');
  if (remainingTabs !== 0 && remainingTabs !== 1) throw new Error('Exiting tab still attached');
  checkClock(origin, observedAt, elapsed);
}

function checkClock(origin: number | null, observedAt: number, elapsed: number | null) {
  if (origin === null || elapsed === null) throw new Error('Missing first buffered refresh');
  strictEqual(origin >= 0, true, 'Invalid first buffered refresh');
  strictEqual(elapsed, observedAt - origin, 'Inconsistent exit clock');
  if (!(elapsed >= 0 && elapsed < 1000)) throw new Error('Exit not proven before the synchronized timeout');
}

/** Example: identical stale screenshots cannot prove that RESET was repainted as SURVIVOR. */
export function checkSurvivor({survivor, reset, reference}: Record<'survivor' | 'reset' | 'reference', Progress>) {
  strictEqual(survivor.text, 'SURVIVOR', 'Unexpected survivor text');
  strictEqual(reset.text, 'RESET', 'Unexpected reset text');
  strictEqual(reference.text, 'SURVIVOR', 'Unexpected reference text');
  checkProgress(reset.hash, survivor.hash, reference.hash);
}
