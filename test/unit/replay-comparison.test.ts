/** @file Demonstrate independent failure of the parser and presentation oracles. */
import {test, expect} from 'bun:test';
import {assertFrame, fingerprint, mismatch, ReplayMismatch} from '../replay/compare';
import {cuts} from '../replay/schedule';
import {assertPressure} from '../replay/pressure';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';

test('a wrong cell and a stale frame fail independently', () => {
  const state = {lines: [['a', 1]], cursor: [1, 0], columns: 12, rows: 4, buffer: 'normal', scrollback: 0};
  const reference = fingerprint(state, 'current');
  expect(mismatch(reference, fingerprint({...state, lines: [['b', 1]]}, 'current'))).toEqual({
    cells: true,
    picture: false
  });
  expect(mismatch(reference, fingerprint(state, 'stale'))).toEqual({cells: false, picture: true});
});

const expand = (chunks: typeof manifest.chunks) =>
  chunks.flatMap(({length, offset, atMs}) => Array.from({length}, (_, index) => [offset + index, atMs]));

test('checkpoint pauses preserve every scheduled byte and timestamp, including a straddling write', () => {
  let start = 0;
  const pieces = manifest.expectedCheckpoints.flatMap(({byteOffset}) => {
    const range = cuts(manifest.chunks, start, byteOffset);
    start = byteOffset;
    return range;
  });
  expect(pieces).toHaveLength(manifest.chunks.length + 1);
  expect(expand(pieces)).toEqual(expand(manifest.chunks));
  expect(pieces).toContainEqual({offset: 100, length: 2, atMs: 200});
});

test('the writer refuses disjoint schedules or a missing tail', () => {
  expect(() => cuts([{offset: 1, length: 2, atMs: 0}], 0, 3)).toThrow('Non-contiguous');
  expect(() => cuts([], 0, 2)).toThrow('Incomplete');
});

test('one-slot pressure needs two visible panes, an eviction and actual recovery', () => {
  const report = {mode: 'over-pool', panes: 2, contexts: 1, restoredContexts: 1, counts: [1, 0, 1], evictions: 1};
  expect(() => assertPressure(report)).not.toThrow();
  for (const fault of [{panes: 1}, {contexts: 0}, {counts: [1, 2, 1]}, {restoredContexts: 0}, {evictions: 0}]) {
    expect(() => assertPressure({...report, ...fault})).toThrow();
  }
});

test('failed frames carry both signatures into the JSON evidence', () => {
  const expected = {cells: 'normal', picture: 'current'};
  const actual = {cells: 'normal', picture: 'stale'};
  expect(() => assertFrame('cleanup', expected, expected)).not.toThrow();
  try {
    assertFrame('cleanup', expected, actual);
    throw new Error('Stale picture accepted');
  } catch (error) {
    expect(error).toBeInstanceOf(ReplayMismatch);
    const serialized = JSON.stringify(error);
    expect(JSON.parse(serialized)).toEqual({
      checkpoint: 'cleanup',
      expected,
      actual,
      difference: {cells: false, picture: true}
    });
  }
});
