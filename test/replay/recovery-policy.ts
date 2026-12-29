/** @file Define the xterm 6 timeout trace and its independent presentation and timing checks. */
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
export const exitScript = String.raw`read -r; printf '\033[?2026hEXIT'; exit 0`;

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

type Progress = Readonly<{hash: string; text: string | null}>;
type Observations = Record<keyof typeof expectedLines, Progress>;

/** Example: a committed NEXT that retains RECOVER pixels fails even if its text is correct. */
export function checkFrames(frames: Observations) {
  for (const name of ['before', 'recovered', 'reference', 'next', 'final'] as const) {
    if (frames[name].text !== expectedLines[name]) throw new Error(`Unexpected parser state at ${name}`);
  }
  checkProgress(frames.before.hash, frames.recovered.hash, frames.reference.hash);
  checkProgress(frames.reference.hash, frames.next.hash, frames.final.hash);
}
