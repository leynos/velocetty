/** @file Guard pane identity and image provenance when selected markers are scored. */
import {expect, test} from 'bun:test';
import {failedSelections, scorePaneMarkers, selectPaneMarkers} from '../replay/four-pane/pane-markers';
import type {GlyphPixelCapture} from '../replay/four-pane/glyph-capture';
import type {GlyphProbeSelection, SelectedGlyphProbe} from '../replay/four-pane/selected-glyph';

function selection(pane: number): GlyphProbeSelection {
  const probe: SelectedGlyphProbe = {
    pane,
    workload: pane === 0 ? 'recap' : 'Notcurses',
    uid: `uid-${pane}`,
    generation: pane + 7,
    marker: 'A',
    row: 0,
    column: 1,
    columns: 80,
    rows: 24
  };
  return {status: 'ready', probe};
}

function capture(pane: number, valid: boolean): GlyphPixelCapture {
  const expected = Buffer.from([255, 255, 255, 255, 0, 0, 0, 0]).toString('base64');
  const actual = Buffer.from([240, 240, 240, 255, 18, 18, 18, 255]).toString('base64');
  return {
    pane,
    valid,
    cells: valid ? [{row: 0, column: 1, glyph: 'A', width: 2, height: 1, expected, actual}] : [],
    frameSha256: `frame-${pane}`,
    reason: valid ? null : `missing pane ${pane}`
  };
}

test('a missing pane state retains its original slot', () => {
  const state = {uid: 'uid-0', generation: 7, cols: 80, rows: 24, lines: ['A']};
  const selected = selectPaneMarkers([state, state, state], ['A', 'A', 'A', 'A']);
  expect(selected.selections).toHaveLength(4);
  expect(selected.selections[3]).toMatchObject({pane: 3, status: 'incomplete', reason: 'Pane state is missing'});
});

test('failed capture keeps each ready probe identity', () => {
  const failed = failedSelections([selection(0), selection(1)], 'camera unavailable');
  expect(failed).toMatchObject([
    {pane: 0, uid: 'uid-0', generation: 7, marker: 'A', status: 'incomplete'},
    {pane: 1, uid: 'uid-1', generation: 8, marker: 'A', status: 'incomplete'}
  ]);
});

test('reversed captures pair by pane and retain both image hashes and identities', () => {
  const scored = scorePaneMarkers([selection(0), selection(1)], [capture(1, false), capture(0, true)]);
  expect(scored).toMatchObject([
    {pane: 0, uid: 'uid-0', generation: 7, marker: 'A', status: 'verified', frameSha256: 'frame-0'},
    {
      pane: 1,
      uid: 'uid-1',
      generation: 8,
      marker: 'A',
      status: 'incomplete',
      reason: 'missing pane 1',
      frameSha256: 'frame-1'
    }
  ]);
});
