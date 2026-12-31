/**
 * @file Verify the shared parser oracle and scoped renderer pictures used by the Electron fast lane.
 * A matching checkpoint ID is required even when the frame count is correct.
 */
import {expect, test} from 'bun:test';
import original from '../replay/baseline.json';
import pictures from '../replay/pictures-6.0.json';
import {baseline, composeBaseline, fixture} from '../replay/visible-references';
import {verify} from '../replay/compare';

test('visible references retain fixture order and 5.3 cells while replacing both cursor states', () => {
  const ids = fixture.expectedCheckpoints.map(({id}) => id);
  expect(baseline.map(({id}) => id)).toEqual(ids);
  expect(composeBaseline(pictures.toReversed())).toEqual(baseline);
  for (const [index, entry] of baseline.entries()) {
    const parser = original[index];
    const frame = pictures.find(({id}) => id === entry.id);
    if (!frame) throw new Error(`No test frame for ${entry.id}`);
    expect(entry.signature.cells).toBe(parser.signature.cells);
    expect(entry.signature.picture).toBe(frame.picture);
    expect(Object.hasOwn(entry, 'hiddenCursorPicture')).toBe(Object.hasOwn(frame, 'hiddenCursorPicture'));
    if (frame.hiddenCursorPicture) {
      expect(entry).toHaveProperty('hiddenCursorPicture', frame.hiddenCursorPicture);
    }
  }
});

for (const {id} of pictures) {
  test(`a substitute picture cannot hide the missing ${id} frame`, () => {
    const frames = pictures.map((picture) => (picture.id === id ? {...picture, id: 'unrelated'} : picture));
    expect(() => composeBaseline(frames)).toThrow(`Missing 6.0 screenshot for ${id}`);
  });
}

test('removing a calibrated hidden cursor never reintroduces the old image', () => {
  const withoutHidden = composeBaseline(pictures.map(({id, picture}) => ({id, picture})));
  expect(withoutHidden.every((frame) => !Object.hasOwn(frame, 'hiddenCursorPicture'))).toBe(true);
  const [first] = original;
  // Vary only the alternate-screen picture. Every control needs a complete trace.
  const sample = (picture: string) => [{id: first.id, signature: {...first.signature, picture}}, ...baseline.slice(1)];
  const scoped = pictures[0].hiddenCursorPicture;
  const legacy = first.hiddenCursorPicture;
  if (!scoped || !legacy) throw new Error('Missing cursor control');
  verify(sample(scoped), baseline);
  expect(() => verify(sample(scoped), withoutHidden)).toThrow('mismatch');
  expect(() => verify(sample(legacy), baseline)).toThrow('mismatch');
  expect(() => verify(sample(first.signature.picture), baseline)).toThrow('mismatch');
});
