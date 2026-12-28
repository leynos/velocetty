/**
 * @file Compare parser state and presented pixels from an independent rapid PTY run.
 * A matching buffer does not count as a matching presented image.
 */
import {digest} from '../replay/digest';
import {fingerprint} from '../replay/compare';
import {requireRapidGlyphs, type RapidGlyphLines} from './rapid-image';
import type {RapidParserState} from './rapid-trace';

export type RapidCapture<State extends RapidParserState = RapidParserState> = {
  state: State;
  image: Buffer;
  devicePixelRatio?: number;
  clipOrigin?: {x: number; y: number};
};

/** Example: compareRapidCaptures reports a stale picture even when parsed cells match. */
export function compareRapidCaptures<Reference extends RapidParserState, Observed extends RapidParserState>(
  reference: RapidCapture<Reference>,
  observed: RapidCapture<Observed>
) {
  const expected = fingerprint(reference.state, digest(reference.image));
  const actual = fingerprint(observed.state, digest(observed.image));
  const referenceText = reference.state.lines.map(({text}) => text);
  const observedText = observed.state.lines.map(({text}) => text);
  return {
    parserTextMatch: JSON.stringify(referenceText) === JSON.stringify(observedText),
    cursorMatch: JSON.stringify(reference.state.cursor) === JSON.stringify(observed.state.cursor),
    gridMatch: reference.state.columns === observed.state.columns && reference.state.rows === observed.state.rows,
    bufferMatch: reference.state.buffer === observed.state.buffer,
    cellStateMatch: expected.cells === actual.cells,
    imageMatch: expected.picture === actual.picture,
    referenceImageSha256: expected.picture,
    observedImageSha256: actual.picture
  };
}

/** Example: rapidComparisonMatches is false when any parser, cell, or image field differs. */
export function rapidComparisonMatches(comparison: ReturnType<typeof compareRapidCaptures>) {
  return (
    comparison.parserTextMatch &&
    comparison.cursorMatch &&
    comparison.gridMatch &&
    comparison.bufferMatch &&
    comparison.cellStateMatch &&
    comparison.imageMatch
  );
}

/** Example: reject a final image missing the caller's expected workload glyphs. */
export function requireDistinctStart(start: RapidCapture, final: Buffer, workload: RapidGlyphLines): void {
  if (start.state.lines.some(({text}) => text.trim())) throw new Error('Expected a blank starting terminal');
  if (start.image.equals(final)) throw new Error('Starting image still shows the reference');
  requireRapidGlyphs(start.image, final, {
    columns: start.state.columns,
    rows: start.state.rows,
    finalLine: workload.finalLine,
    finalSentinel: workload.finalSentinel,
    devicePixelRatio: start.devicePixelRatio ?? 1,
    clipOrigin: start.clipOrigin
  });
}
