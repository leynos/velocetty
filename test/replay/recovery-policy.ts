/**
 * @file Define the synchronized-output trace and pure timing and frame checks.
 * abandoned-update.ts supplies live observations. The recovery-policy unit suite
 * supplies controlled observations to detect missed timeouts and stale pictures.
 */
import {strictEqual} from 'node:assert';

export const begin = '\x1B[?2026h';
export const end = '\x1B[?2026l';
export const clear = '\x1B[?25l\x1B[2J\x1B[H';
export const boundaryExpectation = {before: true, after: false, next: true, closed: false};
export const expectedLines = {
  before: 'BEFORE',
  recovered: 'RECOVER',
  reference: 'RECOVER',
  next: 'NEXT',
  final: 'NEXT'
};
export const exitScript = String.raw`stty -echo -opost
while read -r command; do
  case "$command" in
    arm-exit) printf '\033[?2026h\033[?25l\033[2J\033[HEXIT' ;;
    finish-exit) exit 0 ;;
    arm-survivor) printf '\033[?2026h\033[?25l\033[2J\033[HSURVIVOR' ;;
    release) printf '\033[?2026l' ;;
    reset) printf '\033[2J\033[HRESET' ;;
    reference) printf '\033[2J\033[HSURVIVOR' ;;
  esac
done`;

/** Example: only the late case sends a terminator after the abandoned frame times out. */
export function recoveryTrace(late: boolean) {
  return {
    before: `${clear}BEFORE`,
    abandon: `${begin + clear}RECOVER`,
    release: late ? end : '',
    reference: `${clear}RECOVER`,
    next: `${begin + clear}NEXT`,
    close: end,
    final: `${clear}NEXT`
  };
}

export type Boundary = {before: boolean; after: boolean; next: boolean; closed: boolean};

/** Example: an abandoned frame should still be buffered at 999 ms and released at 1,001 ms. */
export function checkBoundary({before, after, next, closed}: Boundary) {
  if (!before || after) throw new Error('Unexpected timeout boundary');
  if (!next || closed) throw new Error('Subsequent frame did not synchronize');
}

/** Example: the post-timeout picture must match an explicit unsynchronized repaint. */
export function checkProgress(first: string, recovered: string, reference: string) {
  if (first === reference || recovered !== reference) throw new Error('Missing visible recovery');
}

export type Progress = Readonly<{hash: string; text: string | null}>;
type Observations = Record<keyof typeof expectedLines, Progress>;

/** Example: a committed NEXT that retains RECOVER pixels fails even if its text is correct. */
export function checkFrames(frames: Observations) {
  for (const name of ['before', 'recovered', 'reference', 'next', 'final'] as const) {
    if (frames[name].text !== expectedLines[name]) throw new Error(`Unexpected parser state at ${name}`);
  }
  checkProgress(frames.before.hash, frames.recovered.hash, frames.reference.hash);
  checkProgress(frames.reference.hash, frames.next.hash, frames.final.hash);
}

type TimedBoundary = Boundary & {
  activeBefore: boolean;
  activeAfter: boolean;
  activeNext: boolean;
  activeCancelled: boolean;
  beforeElapsed: number;
  afterElapsed: number;
  cancelledClosed: boolean;
  cancelledElapsed: number;
  nextElapsed: number;
};

/** Example: the hidden frame must outlive the old deadline while its own deadline is still ahead. */
export function checkTimedBoundary(sample: TimedBoundary, hidden: boolean) {
  checkBoundary(sample);
  for (const key of ['activeBefore', 'activeAfter', 'activeCancelled', 'activeNext'] as const) {
    strictEqual(sample[key], !hidden, `Wrong tab at ${key}`);
  }
  strictEqual(sample.beforeElapsed, 999, 'Missing pre-timeout sample');
  strictEqual(sample.afterElapsed, 1001, 'Missing post-timeout sample');
  strictEqual(sample.cancelledClosed, true, 'Cancelled frame remained open');
  strictEqual(sample.cancelledElapsed, 1100, 'Missing cancelled deadline crossing');
  if (!(sample.nextElapsed > 0 && sample.nextElapsed < 1000)) throw new Error('Outside the next frame window');
}

/** Example: only an active, armed terminal showing EXIT can be allowed to exit. */
export function matchesPtyState(
  state: {active: boolean; armed: boolean; text: string | null},
  expected: string,
  armed: boolean
) {
  return state.active && state.armed === armed && state.text === expected;
}
