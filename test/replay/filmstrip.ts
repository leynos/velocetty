/**
 * @file Define the synchronized filmstrip's parser and timing contract.
 * Pure checkpoint and renderer rules live beside the screenshot classifier so
 * synchronized.ts and the filmstrip unit tests share one explicit contract.
 */
export type Renderer = 'webgl' | 'canvas' | 'dom';
export type Revision = '5.3' | '5.5' | '6.0';

export type Picture = {
  hash: string;
  captureStartedAtMs: number;
  captureCompletedAtMs: number;
  deadlineAtMs: number;
  finalFrameObserved: boolean;
};

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | Readonly<{[key: string]: JsonValue}>;
export type JsonObject = Readonly<{[key: string]: JsonValue}>;
export type CheckpointText = Readonly<{file: string; text: string | null}>;

export const expectedCheckpoints = ['STABLE A', '', 'READY ', 'READY é B'] as const;

/** Example: requireCheckpointText rejects a changed final parser line. */
export function requireCheckpointText(pictures: readonly CheckpointText[]) {
  if (pictures.length !== expectedCheckpoints.length) throw new Error('Unexpected parser checkpoint count');
  for (const [index, expected] of expectedCheckpoints.entries()) {
    const picture = pictures.at(index);
    if (picture?.text !== expected) {
      throw new Error(`Unexpected parser checkpoint in ${picture?.file ?? index}`);
    }
  }
}

/** Example: xterm.js 6.0 is the only strict synchronized-output comparison. */
export function requiresStrictComparison(revision: Revision) {
  return revision === '6.0';
}

/** Example: a changed renderer fails the trial with the same explicit message. */
export function requireRendererMatch(expected: Renderer, actual: Renderer, message = 'Renderer changed during trial') {
  if (actual !== expected) throw new Error(message);
}

/** Example: a visible intermediate clear exposes an incomplete synchronized update. */
export function classify([a, clear, partial, b]: Picture[]) {
  if (a.hash === b.hash) throw new Error('Missing final change');
  const exposed = [clear, partial].some((frame) => frame.hash !== a.hash);
  const intermediate = [clear, partial].some((frame) => frame.hash !== a.hash && frame.hash !== b.hash);
  return {
    exposed,
    intermediate,
    captureCompletedBeforeDeadline:
      Math.max(clear.captureCompletedAtMs, partial.captureCompletedAtMs, b.captureCompletedAtMs) < b.deadlineAtMs,
    finalFrameObserved: b.finalFrameObserved
  };
}

function requireSensitiveControl(control: readonly Picture[]) {
  if (!control[3].finalFrameObserved) throw new Error('Unconfirmed control endpoint');
  if (!classify([...control]).intermediate) throw new Error('Insensitive positive control');
}

function sameEndpoints(control: readonly Picture[], sync: readonly Picture[]) {
  return control[0].hash === sync[0].hash && control[3].hash === sync[3].hash;
}

/** Example: compare the unbracketed control against the bracketing run at the same geometry. */
export function verifyPair(control: readonly Picture[], sync: readonly Picture[], strict: boolean) {
  requireSensitiveControl(control);
  if (!sameEndpoints(control, sync)) throw new Error('Endpoints differ');
  const result = classify([...sync]);
  if (!strict) return result;
  requireAtomic(result);
  return result;
}

function requireAtomic(result: ReturnType<typeof classify>) {
  if (!result.captureCompletedBeforeDeadline || !result.finalFrameObserved) {
    throw new Error('Missed the synchronization window');
  }
  if (result.exposed) throw new Error('Partial frame visible');
}

/** Example: filmstripWrites(true) brackets the update but still splits the CSI and UTF-8 character. */
export function filmstripWrites(sync: boolean) {
  return {
    initial: '\x1B[?25l\x1B[2J\x1B[HSTABLE A',
    begin: sync ? '\x1B[?2026h\x1B[' : '\x1B[',
    clear: '2J\x1B[H',
    prefix: 'READY ',
    leadingByte: [195],
    trailingByte: [169],
    end: sync ? ' B\x1B[?2026l' : ' B'
  };
}

/** Example: a stale partial image fails even if the parser has already reached B. */
export function matchesFinal(frame: {hash: string; text: string | null}, initial: string, reference: string) {
  return frame.text === expectedCheckpoints[3] && frame.hash !== initial && frame.hash === reference;
}
