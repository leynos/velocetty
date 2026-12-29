/** @file Pin the atlas workload and exercise visual and parser failures independently. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {createHash} from 'node:crypto';
import {
  atlasSweep,
  verifyNaturalTurnover,
  verifyFontSample,
  expectedGlyphs,
  glyphPage,
  glyphCycle,
  verifyGlyphs,
  verifyReturn
} from '../replay/glyphs';

test('pressure pages vary colours without overwriting the stationary first row', () => {
  const reference = glyphPage(0);
  expect(glyphPage(1)).not.toEqual(reference);
  expect(reference.startsWith('\x1B[2;1H')).toBe(true);
  expect(reference.endsWith('\x1B[18;1HEND')).toBe(true);
  const {trace, pressure} = glyphCycle();
  expect(pressure).toHaveLength(32);
  const checksum = createHash('sha256').update(trace).digest('hex');
  expect(checksum).toBe('01c3241c2c43e41fada61e82419b35a3b798ec09693ad0a30a948e6262ba84ae');
});

test('reject stale pictures independently of cursor drift', () => {
  expect(() => verifyReturn('first', 'stale')).toThrow('Returning page');
  verifyReturn('first', 'first');
  verifyGlyphs(expectedGlyphs);
  expect(() => verifyGlyphs({...expectedGlyphs, cursor: [4, 17]})).toThrow('sentinel');
});

test('reject a consistent width error or a damaged stationary glyph, even in the initial frame', () => {
  const widths = expectedGlyphs.widths.map((row) => [...row]);
  widths[16][41] = 1;
  expect(() => verifyGlyphs({...expectedGlyphs, widths})).toThrow('widths');
  const lines = [...expectedGlyphs.lines];
  lines[0] = 'KEEP';
  expect(() => verifyGlyphs({...expectedGlyphs, lines})).toThrow('text');
});

test('the extended colour sweep preserves the reference row and reaches 96 unique pages', () => {
  const sweep = atlasSweep();
  expect(new Set(sweep).size).toBe(96);
  expect(sweep.every((page) => page.startsWith('\x1B[2;1H'))).toBe(true);
  const initial = {changed: 0, removed: 0, tracksRemoval: true, observable: true};
  expect(() => verifyNaturalTurnover(initial, initial)).toThrow('No natural atlas removal');
  expect(verifyNaturalTurnover(initial, {...initial, removed: 1})).toBe('removal-event');
});

test('only removals after the reference count as natural turnover', () => {
  const initial = {changed: 0, tracksRemoval: true, removed: 3, observable: true};
  for (const removed of [0, 2, 3])
    expect(() => verifyNaturalTurnover(initial, {...initial, removed})).toThrow('after the reference');
  expect(verifyNaturalTurnover(initial, {...initial, removed: 4})).toBe('removal-event');
  expect(() => verifyNaturalTurnover(initial, {...initial, tracksRemoval: false})).toThrow('tracking changed');
});

test('WebGL APIs without removal events require a later atlas change and report that limitation', () => {
  const initial = {changed: 4, removed: 0, tracksRemoval: false, observable: true};
  expect(verifyNaturalTurnover(initial, {...initial, changed: 5})).toBe('atlas-change-only');
  expect(() => verifyNaturalTurnover(initial, initial)).toThrow('No natural atlas change');
  expect(() => verifyNaturalTurnover({...initial, observable: false}, {...initial, observable: false})).toThrow(
    'Atlas change events are unavailable'
  );
});

test('the effective platform fonts must cover the complete pressure sample', () => {
  const fonts = [
    {postScriptName: 'DejaVuSansMono', glyphCount: 141},
    {postScriptName: 'DejaVuSans', glyphCount: 512},
    {postScriptName: 'DroidSansFallback', glyphCount: 17},
    {postScriptName: 'NotoColorEmoji', glyphCount: 17}
  ];
  verifyFontSample(fonts);
  expect(() => verifyFontSample(fonts.slice(0, 3))).toThrow('font coverage');
  expect(() => verifyFontSample([...fonts.slice(0, 3), {postScriptName: 'NotoColorEmoji', glyphCount: 16}])).toThrow();
});

const options = {numRuns: fastCheckRunCount(), seed: 346};
const pageIndex = fc.integer({min: 1, max: 128});

test('every pressure page addresses only rows below the sentinel and returns to END', () => {
  fc.assert(
    fc.property(pageIndex, (index) => {
      const page = glyphPage(index);
      expect(page.startsWith('\x1B[2;1H')).toBe(true);
      expect(page.endsWith('\x1B[18;1HEND')).toBe(true);
      expect(page.replaceAll('\x1B[', '␛')).not.toMatch(/␛1;\d+H/u);
    }),
    options
  );
});

test('each row alternates style and stays in the indexed or RGB colour range', () => {
  fc.assert(
    fc.property(pageIndex, fc.integer({min: 0, max: 15}), (index, row) => {
      const command = (page: number) =>
        glyphPage(page)
          .split(`\x1B[${row + 2};1H\x1B[2K\x1B[`)[1]
          .split('m')[0]
          .split(';')
          .map(Number);
      const [style, foreground, mode, ...colour] = command(index);
      expect([style, command(index - 1)[0]].toSorted()).toEqual([1, 3]);
      expect(foreground).toBe(38);
      if (index <= 32) {
        expect(mode).toBe(5);
        expect(colour).toHaveLength(1);
        expect(colour[0]).toBeGreaterThanOrEqual(16);
        expect(colour[0]).toBeLessThanOrEqual(231);
      } else {
        expect(mode).toBe(2);
        expect(colour).toEqual([index, row * 15, 180]);
      }
    }),
    options
  );
});

// Model the addressed rows, retaining their style bytes. The live probe checks real pixels.
function replayRows(screen: Map<number, string>, data: string) {
  const addressed = data.replaceAll('\x1B[', '␛').split(/␛(\d+);1H/u);
  for (let i = 1; i < addressed.length; i += 2) screen.set(Number(addressed[i]), addressed[i + 1]);
  return JSON.stringify([...screen]);
}

test('generated page histories converge on the same return after a clear', () => {
  fc.assert(
    fc.property(fc.array(pageIndex, {minLength: 1, maxLength: 10}), fc.nat(), (pages, point) => {
      const screen = new Map<number, string>();
      const first = replayRows(screen, glyphPage(0));
      for (const [i, index] of pages.entries()) {
        if (i === point % pages.length) screen.clear();
        const stale = replayRows(screen, glyphPage(index));
        expect(() => verifyReturn(first, stale)).toThrow('Returning page');
      }
      verifyReturn(first, replayRows(screen, glyphPage(0)));
    }),
    options
  );
});

test('single-cell width and text changes fail at any generated location', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 17}), fc.nat(), (row, offset) => {
      const widths = expectedGlyphs.widths.map((values) => [...values]);
      widths[row][offset % widths[row].length] += 1;
      expect(() => verifyGlyphs({...expectedGlyphs, widths})).toThrow('widths');
      const lines = [...expectedGlyphs.lines];
      const points = [...lines[row]];
      points[offset % points.length] = '?';
      lines[row] = points.join('');
      expect(() => verifyGlyphs({...expectedGlyphs, lines})).toThrow('text');
    }),
    options
  );
});
