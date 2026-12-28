/** @file Pin the atlas workload and exercise visual and parser failures independently. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {expectedGlyphs, glyphPage, glyphCycle, verifyGlyphs, verifyReturn} from '../replay/glyphs';

test('pressure pages vary colours without overwriting the stationary first row', () => {
  const reference = glyphPage(0);
  expect(glyphPage(1)).not.toEqual(reference);
  expect(reference.startsWith('\x1B[2;1H')).toBe(true);
  expect(reference.endsWith('\x1B[18;1HEND')).toBe(true);
  const {trace, pressure} = glyphCycle();
  expect(pressure).toHaveLength(32);
  const checksum = createHash('sha256').update(trace).digest('hex');
  expect(checksum).toBe('4e8d1efb231cc8f870ed052c6433a055829019a2341061a396491d6e8de82c8b');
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
