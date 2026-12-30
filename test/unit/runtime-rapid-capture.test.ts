/** @file Check the rapid image oracle against a saved synthetic Electron capture. */
import {readFileSync} from 'node:fs';
import {expect, test} from 'bun:test';
import {requireRapidGlyphs} from '../runtime-smoke/rapid-image';
import {rapidFinalSentinel} from '../runtime-smoke/rapid-trace';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/rapid-electron/${name}.png`, import.meta.url));

test('qualifies recorded Electron glyphs at the observed clip scale', () => {
  // Ibara Xvfb, Electron 45.2.1, WebGL, 406-after-5: 415 x 210 screenshot,
  // 30 x 12 parser grid, DPR 1.2 and the CSS clip origin in its report.
  const start = fixture('start');
  const reference = fixture('reference');
  const geometry = {
    columns: 30,
    rows: 12,
    finalLine: 'REDRAW-31',
    finalSentinel: rapidFinalSentinel,
    devicePixelRatio: 1.2000000476837158,
    clipOrigin: {x: 13.997395515441895, y: 79.98697662353516}
  };
  expect(() => requireRapidGlyphs(start, reference, geometry)).not.toThrow();
  expect(() => requireRapidGlyphs(start, reference, {...geometry, devicePixelRatio: 1})).toThrow('lacks glyph');
});
