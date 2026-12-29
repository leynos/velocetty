/**
 * @file Compare each real loss transition with the matching renderer in a clean profile.
 * loss.ts supplies the hashes of every terminal line, the selected range and the
 * exact displayed crop. A frame crossing a renderer switch has no valid identity.
 */
import assert from 'node:assert/strict';
import type {IBufferRange} from '@xterm/xterm';
import {assertFrame} from './compare';

export type LossRenderer = 'dom' | 'webgl';
type Identity = Readonly<{contexts: number; domRows: number}>;
export type LossFrame = Readonly<{
  name: string;
  start: Identity;
  end: Identity;
  picture: string;
  cells: string;
  cursorX: number;
  cursorY: number;
  baseY: number;
  viewportY: number;
  selection: string;
  range: IBufferRange | undefined;
}>;

function requireRenderer(frame: LossFrame, renderer: LossRenderer) {
  const expected = renderer === 'dom' ? {contexts: 0, domRows: 1} : {contexts: 1, domRows: 0};
  assert.deepEqual(frame.start, expected, `${frame.name}: unexpected renderer before capture`);
  assert.deepEqual(frame.end, expected, `${frame.name}: unexpected renderer after capture`);
}

/** Example: the same visible text with a changed scrollback cell must fail recovery. */
export function requireLossFrame(frame: LossFrame, reference: LossFrame, renderer: LossRenderer) {
  requireRenderer(frame, renderer);
  requireRenderer(reference, renderer);
  assertFrame(frame.name, reference, frame);
  requireLossState(frame, reference);
}

const position = ({cursorX, cursorY, baseY, viewportY, selection, range}: LossFrame) => ({
  cursorX,
  cursorY,
  baseY,
  viewportY,
  selection,
  range
});

/** Example: a DOM fallback must retain the preceding WebGL state even though its raster differs. */
export function requireLossState(frame: LossFrame, reference: LossFrame) {
  assert.equal(frame.cells, reference.cells, `${frame.name}: terminal cells changed`);
  assert.deepEqual(position(frame), position(reference), `${frame.name}: cursor, scrollback or selection changed`);
}

/** Example: reject a blank, stale or unsettled reference before forcing any context loss. */
export function requireStableReference({
  first,
  second,
  renderer,
  prior
}: Readonly<{
  first: LossFrame;
  second: LossFrame;
  renderer: LossRenderer;
  prior: readonly string[];
}>) {
  requireLossFrame(second, first, renderer);
  assert.equal(first.selection, 'KEEP');
  assert.ok(first.baseY > 0, 'Expected scrollback');
  assert.ok(!prior.includes(first.picture), `${first.name}: blank or stale reference`);
}
