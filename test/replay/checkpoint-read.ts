/**
 * @file Read checkpoint cells, paint and screenshot the terminal, then count contexts.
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
  paintAndCaptureFrame: (page: P, accepted: readonly string[]) => Promise<Frame>;
  contexts: (page: P) => Promise<number>;
};
type FrameReader<P, S extends State> = Pick<Reader<P, S>, 'paintAndCaptureFrame' | 'contexts'>;

export const electronCheckpointReader: Reader<Page, Awaited<ReturnType<typeof snapshot>>> = {
  snapshot,
  paintAndCaptureFrame: paintAndCaptureUntilCurrent,
  contexts: liveContexts
};

/** Example: readCheckpointState(page, reader) observes cells before the frame is sampled. */
export const readCheckpointState = <P, S extends State>(page: P, reader: Reader<P, S>) => reader.snapshot(page);

/** Example: paintAndReadCheckpointFrame(page, state, ['current'], reader) returns a matching signature. */
export async function paintAndReadCheckpointFrame<P, S extends State>(
  page: P,
  state: S,
  accepted: readonly string[],
  reader: FrameReader<P, S>
) {
  const frame = await reader.paintAndCaptureFrame(page, accepted);
  const signature = fingerprint(state, frame.picture);
  return {frame, signature, contexts: await reader.contexts(page)};
}
