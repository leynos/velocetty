/**
 * @file Read checkpoint cells, frame and contexts without writing terminal input.
 * run.ts observes parser state before the compositor wait so both sides of the checkpoint remain available for diagnosis.
 */
import type {Page} from 'playwright';
import {fingerprint} from './compare';
import {liveContexts} from './contexts';
import {paintAndCaptureUntilCurrent} from './presentation';
import {snapshot} from './probe';

type State = Parameters<typeof fingerprint>[0];
type Frame = Awaited<ReturnType<typeof paintAndCaptureUntilCurrent>>;
type Reader<P, S extends State> = {
  snapshot: (page: P) => Promise<S>;
  frame: (page: P, accepted: readonly string[]) => Promise<Frame>;
  contexts: (page: P) => Promise<number>;
};

export const electronCheckpointReader: Reader<Page, Awaited<ReturnType<typeof snapshot>>> = {
  snapshot,
  frame: paintAndCaptureUntilCurrent,
  contexts: liveContexts
};

/** Example: readCheckpointState(page, reader) observes cells before the frame is sampled. */
export const readCheckpointState = <P, S extends State>(page: P, reader: Reader<P, S>) => reader.snapshot(page);

/** Example: paintAndReadCheckpointFrame(page, state, ['current'], reader) returns a matching signature. */
export async function paintAndReadCheckpointFrame<P, S extends State>(
  page: P,
  state: S,
  accepted: readonly string[],
  reader: Reader<P, S>
) {
  const frame = await reader.frame(page, accepted);
  const signature = fingerprint(state, frame.picture);
  return {frame, signature, contexts: await reader.contexts(page)};
}
