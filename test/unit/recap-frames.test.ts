/** @file Pin the offline input independently of the live terminal check. */
import {createHash} from 'node:crypto';
import {expect, test} from 'bun:test';
import {recap} from '../replay/recap/frames';
import {checkState} from '../replay/recap/check';
import {checkAtomic, delivery} from '../replay/recap/delivery';
import fixture from '../replay/recap/fixture.json';

test('synthetic recap brackets, resize and expected narrow caption', () => {
  const frames = recap();
  const bytes = frames.map((frame) => frame.start + frame.end).join('');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    '5abbda989d55b4f34d53f0b055cbf651d27da50b1683db0b5a71c57ef0205aa8'
  );
  expect(frames[8].lines).toEqual(['▘▝▗▖▘▝▗▖▘▝', '08 12 revi', 'ews', '08']);
  expect(frames[23].lines.slice(1)).toEqual(['23 03 releases', '', '23']);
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
  const rows = frame.lines.map((text) => ({
    wrapped: false,
    cells: Array.from({length: frame.cols}, (_, x) => ({
      chars: text.charAt(x),
      width: 1,
      fg: x < text.length ? 0x88_63_47 : null,
      bg: x < text.length ? 199_192 : null
    }))
  }));
  return {
    rows,
    type: 'alternate',
    baseY: 0,
    cursorX: 2,
    cursorY: 3,
    wrap: true,
    wrapDuringPaint: false,
    synchronized: true,
    released: true
  } as const;
}

test('reject a stale colour outside the first cell and a changed caption', () => {
  const state = checkpoint();
  checkState(fixture[8], state, true);
  state.rows[0].cells[9].bg = null;
  expect(() => checkState(fixture[8], state, true)).toThrow('RGB');
  const stale = checkpoint();
  stale.rows[2].cells[0].chars = '?';
  expect(() => checkState(fixture[8], stale, true)).toThrow('Glyph');
});

for (const change of [
  {cursorX: 0},
  {cursorY: 2},
  {baseY: 1},
  {wrap: false},
  {wrapDuringPaint: true},
  {released: false},
  {synchronized: false}
]) {
  test(`reject changed state ${JSON.stringify(change)}`, () => {
    expect(() => checkState(fixture[8], {...checkpoint(), ...change}, true)).toThrow();
  });
}
