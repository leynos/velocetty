/**
 * @file Verify the rapid PTY workload and its independent parser and image comparisons.
 * These focused cases keep the generated trace separate from the frozen baseline fixture.
 */
import {describe, expect, test} from 'bun:test';
import {compareRapidCaptures} from '../runtime-smoke/rapid-observation';
import {rapidFinalSentinel, rapidParserState, rapidRedrawCount, rapidTrace} from '../runtime-smoke/rapid-trace';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';

const parserState = (overrides: Partial<Parameters<typeof rapidParserState>[0]> = {}) => ({
  buffer: 'alternate',
  columns: 57,
  rows: 16,
  scrollback: 0,
  cursor: [6, 3],
  lines: [{text: 'REDRAW-31'}, {text: rapidFinalSentinel}],
  ...overrides
});

describe('rapid PTY trace', () => {
  test('keeps a deterministic 32 redraw sequence inside one synchronized update', () => {
    const first = rapidTrace();
    const second = rapidTrace();
    const text = first.bytes.toString('ascii');
    expect(first.bytes).toEqual(second.bytes);
    expect(first.bytes).toHaveLength(447);
    expect(first.sha256).toBe(second.sha256);
    expect(first.sha256).not.toBe(manifest.rawBytes.sha256);
    expect(first.redrawCount).toBe(rapidRedrawCount);
    expect(text.match(/REDRAW-/g)).toHaveLength(rapidRedrawCount);
    expect(text.indexOf('\u001B[?2026h')).toBeLessThan(text.indexOf('REDRAW-00'));
    expect(text.lastIndexOf('\u001B[?2026l')).toBeGreaterThan(text.lastIndexOf('REDRAW-31'));
    expect(text).toContain(rapidFinalSentinel);
  });

  test('requires the final parser text, alternate buffer and cursor', () => {
    expect(rapidParserState(parserState())).toMatchObject({
      buffer: 'alternate',
      cursor: [6, 3],
      lines: ['REDRAW-31', rapidFinalSentinel]
    });
    expect(() => rapidParserState(parserState({cursor: [5, 3]}))).toThrow('Unexpected rapid PTY cursor');
    expect(() => rapidParserState(parserState({buffer: 'normal'}))).toThrow('Expected alternate screen');
    expect(() => rapidParserState(parserState({lines: [{text: 'REDRAW-30'}, {text: rapidFinalSentinel}]}))).toThrow(
      'Missing final redraw'
    );
    expect(() => rapidParserState(parserState({lines: [{text: 'REDRAW-31'}, {text: 'WRONG'}]}))).toThrow(
      'Missing rapid PTY final sentinel'
    );
  });

  test('reports parser and presented-image mismatches independently', () => {
    const state = parserState();
    const reference = {state, image: Buffer.from('same-frame')};
    const same = compareRapidCaptures(reference, {state: parserState(), image: Buffer.from('same-frame')});
    expect(same).toMatchObject({parserTextMatch: true, cursorMatch: true, cellStateMatch: true, imageMatch: true});

    const stale = compareRapidCaptures(reference, {state: parserState(), image: Buffer.from('stale-frame')});
    expect(stale).toMatchObject({parserTextMatch: true, cursorMatch: true, cellStateMatch: true, imageMatch: false});

    const wrongCursor = compareRapidCaptures(reference, {
      state: parserState({cursor: [7, 3]}),
      image: Buffer.from('same-frame')
    });
    expect(wrongCursor).toMatchObject({parserTextMatch: true, cursorMatch: false, imageMatch: true});
  });
});
