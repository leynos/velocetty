/** @file Pin the atlas workload and exercise visual and parser failures independently. */
import {expect, test} from 'bun:test';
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
  expect(checksum).toBe('9a5838e5ac1271338904507517511f0fc50f1659b15d3c1f60a76a08f9507745');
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
  expect(() => verifyNaturalTurnover({tracksRemoval: true, removed: 0})).toThrow('No natural atlas removal');
  verifyNaturalTurnover({tracksRemoval: true, removed: 1});
  verifyNaturalTurnover({tracksRemoval: false, removed: 0});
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
