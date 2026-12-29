/** @file Pin the offline input independently of the live terminal check. */
import {createHash} from 'node:crypto';
import {verify} from '../replay/recap/verify';
import {expect, test} from 'bun:test';
import {recap} from '../replay/recap/frames';
import {checkState} from '../replay/recap/check';
import {checkAtomic, delivery, classify} from '../replay/recap/delivery';
import fixture from '../replay/recap/fixture.json';

test('synthetic recap brackets, resize and expected narrow caption', () => {
  const frames = recap();
  const bytes = frames.map((frame) => frame.start + frame.end).join('');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    'aa6125ac83043b6e0ba7f473955154c8bde85980851b3df759cf7095459e9a71'
  );
  expect(frames[0].cols).toBe(28);
  expect(frames[0].lines).toHaveLength(9);
  expect(frames[0].lines.slice(0, 6).every((line) => line.length === 28)).toBe(true);
  expect(frames[8].lines.slice(5)).toEqual(['▝▗▖▘▝▗▖▘▝▗', '08 12 revi', 'ews', '08']);
  expect(frames[23].lines.slice(6)).toEqual(['23 03 releases', '', '23']);
  expect(bytes.split('\x1B[?2026h')).toHaveLength(25);
  expect(bytes.split('\x1B[?7h\x1B[?2026l')).toHaveLength(25);
});

test('offline checkpoint fixture pins every byte, caption, colour and geometry', () => {
  expect(recap()).toEqual(fixture);
});

test('delivery counts unique matching images and preserves unclassified callbacks', () => {
  expect(delivery(['one', 'two', 'three'], ['one', 'one', '?', 'three'])).toEqual({
    matched: [0, 0, null, 2],
    distinct: 2,
    missing: [1]
  });
  expect(() => delivery(['one', 'one'], [])).toThrow('Indistinguishable');
});

test('an intermediate clear is evidence on earlier controls and fails on xterm 6', () => {
  checkAtomic('old', 'partial', 'new', false);
  checkAtomic('old', 'old', 'new', true);
  expect(() => checkAtomic('old', 'partial', 'new', true)).toThrow('partial');
  expect(() => checkAtomic('old', 'old', 'old', true)).toThrow('did not change');
});

function checkpoint() {
  const frame = fixture[8];
  const rows = frame.lines.map((text, y) => ({
    wrapped: false,
    cells: Array.from({length: frame.cols}, (_, x) => {
      const band = y < 6 ? (x + y) % 4 : 0;
      const painted = x < text.length;
      return {
        chars: text.charAt(x),
        width: 1,
        fg: painted ? 0x88_63_47 + band * (30 * 256 + 12) : null,
        bg: painted ? 0x03_12_18 + band * (12 * 65_536 + 20) : null
      };
    })
  }));
  return {
    rows,
    type: 'alternate',
    baseY: 0,
    cursorX: 2,
    cursorY: 8,
    wrap: true,
    wrapDuringPaint: false,
    synchronized: true,
    released: true
  } as const;
}

test('reject a stale colour in the last quadrant and a changed caption', () => {
  const state = checkpoint();
  checkState(fixture[8], state, true);
  state.rows[5].cells[9].bg = null;
  expect(() => checkState(fixture[8], state, true)).toThrow('RGB');
  const stale = checkpoint();
  stale.rows[7].cells[0].chars = '?';
  expect(() => checkState(fixture[8], stale, true)).toThrow('Glyph');
});

test('reject a painted quadrant with only its foreground changed', () => {
  const state = checkpoint();
  state.rows[5].cells[9].fg = 0;
  expect(() => checkState(fixture[8], state, true)).toThrow('RGB mismatch at 9,5');
});

test('reject a double-width quadrant even when the glyph matches', () => {
  const state = checkpoint();
  state.rows[5].cells[9].width = 2;
  expect(() => checkState(fixture[8], state, true)).toThrow('Glyph mismatch at 9,5');
});

test('reject a wrapped row even when its cells match', () => {
  const state = checkpoint();
  state.rows[5].wrapped = true;
  expect(() => checkState(fixture[8], state, true)).toThrow('Invalid geometry on row 5');
});

test('reject a short row even when all remaining cells match', () => {
  const state = checkpoint();
  state.rows[5].cells.pop();
  expect(() => checkState(fixture[8], state, true)).toThrow('Invalid geometry on row 5');
});

test('reject a truncated viewport even when all remaining rows match', () => {
  const state = checkpoint();
  state.rows.pop();
  expect(() => checkState(fixture[8], state, true)).toThrow('Unexpected viewport height');
});

for (const [change, message] of [
  [{type: 'normal'}, 'Unexpected buffer'],
  [{cursorX: 0}, 'Unexpected cursor'],
  [{cursorY: 2}, 'Unexpected cursor'],
  [{baseY: 1}, 'Unexpected scroll'],
  [{wrap: false}, 'Unexpected wrapping'],
  [{wrapDuringPaint: true}, 'Unexpected wrapping'],
  [{released: false}, 'Unexpected synchronized'],
  [{synchronized: false}, 'Unexpected synchronized']
] as const) {
  test(`reject changed state ${JSON.stringify(change)}`, () => {
    expect(() => checkState(fixture[8], {...checkpoint(), ...change}, true)).toThrow(message);
  });
}

test('earlier controls must leave the unsupported mode off', () => {
  checkState(fixture[8], {...checkpoint(), synchronized: false}, false);
  expect(() => checkState(fixture[8], checkpoint(), false)).toThrow('Unexpected synchronized');
});

test('distinguish an exposed control from a resize, a full image and an unknown image', () => {
  const reference = [{before: 'resize', after: 'complete', partial: 'resize', control: 'paint', index: 0}];
  const result = classify(reference, ['resize', 'complete', 'paint', 'other', 'paint']);
  expect(result.transition).toEqual([0]);
  expect(result.partial).toEqual([2, 4]);
  expect(result.unresolved).toEqual([3]);
  expect(result.matched).toEqual([null, 0, null, null, null]);
});

test('a rate must restore wrapping, match the backend and verify all frames including the final image', () => {
  const probe = {actual: 'webgl', revision: '6.0'} as const;
  const result = {
    backend: 'webgl' as const,
    delivered: {missing: [], partial: []},
    wrapped: true,
    measured: {states: [checkpoint()]}
  };
  const check = (changes: Partial<Parameters<typeof verify>[1]>) =>
    verify(probe, {...result, ...changes}, [fixture[8]]);
  check({});
  expect(() => check({wrapped: false})).toThrow('Wrap not restored');
  expect(() => check({backend: 'dom'})).toThrow('Renderer changed');
  expect(() => check({delivered: {missing: [0], partial: []}})).toThrow('Final frame missing');
  expect(() => check({delivered: {missing: [], partial: [1]}})).toThrow('Exposed a partial');
  expect(() => check({measured: {states: [{...checkpoint(), cursorY: 1}]}})).toThrow('Unexpected cursor');
});
