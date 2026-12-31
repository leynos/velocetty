/** @file Fault controls for the independent renderer references in replay/loss.ts. */
import {expect, test} from 'bun:test';
import {fingerprint} from '../replay/compare';
import {
  requireLossState,
  requireLossFrame,
  requireStableReference,
  type LossFrame,
  type LossRenderer
} from '../replay/loss-verdict';

function observation(renderer: LossRenderer): LossFrame {
  const identity = renderer === 'dom' ? {contexts: 0, domRows: 1} : {contexts: 1, domRows: 0};
  return {
    name: renderer,
    start: identity,
    end: identity,
    picture: `${renderer}-image`,
    cells: 'retained',
    baseY: 91,
    cursorX: 4,
    cursorY: 9,
    viewportY: 91,
    selection: 'KEEP',
    range: {start: {x: 0, y: 100}, end: {x: 4, y: 100}}
  };
}

for (const renderer of ['dom', 'webgl'] as const) {
  const frame = observation(renderer);
  const other = observation(renderer === 'dom' ? 'webgl' : 'dom');
  test(`${renderer} rejects blank, stale or unsettled references`, () => {
    const controls = ['blank', 'earlier-frame'];
    const compare = (first: LossFrame, second: LossFrame) =>
      requireStableReference({first, second, renderer, prior: controls});
    compare(frame, frame);
    for (const picture of controls) {
      const stale = {...frame, picture};
      expect(() => compare(stale, stale)).toThrow('blank or stale');
      expect(() => compare(stale, frame)).toThrow('mismatch');
      expect(() => requireLossFrame(stale, frame, renderer)).toThrow('mismatch');
    }
  });

  test(`${renderer} requires a consistent identity throughout capture`, () => {
    requireLossFrame(frame, frame, renderer);
    requireLossState(frame, other);
    expect(() => requireLossFrame({...frame, start: other.start}, frame, renderer)).toThrow('before capture');
    expect(() => requireLossFrame({...frame, end: other.end}, frame, renderer)).toThrow('after capture');
    expect(() => requireLossFrame({...frame, picture: other.picture}, frame, renderer)).toThrow('mismatch');
  });
}

test('unchanged visible lines and scrollback length cannot hide a lost history cell or its attributes', () => {
  const retained = observation('dom');
  const sample = (text: string, colour: number) => ({
    ...retained,
    ...fingerprint(
      {
        lines: [{cells: [[text, 1, colour]]}, {text: 'KEEP'}],
        cursor: [4, 0],
        columns: 4,
        rows: 1,
        buffer: 'normal',
        scrollback: 1
      },
      retained.picture
    )
  });
  const expected = sample('A', 1);
  for (const changed of [sample('B', 1), sample('A', 2)]) {
    expect(() => requireLossState(changed, expected)).toThrow('terminal cells changed');
    expect(() => requireLossFrame(changed, expected, 'dom')).toThrow('mismatch');
  }
});

test('the two renderers must agree on cursor, scrollback offset, viewport and selection extent', () => {
  const expected = observation('webgl');
  const actual = observation('dom');
  for (const change of [{cursorX: 0}, {cursorY: 1}, {baseY: 0}, {viewportY: 0}, {selection: ''}, {range: undefined}]) {
    expect(() => requireLossState({...actual, ...change}, expected)).toThrow('cursor, scrollback or selection changed');
  }
});
