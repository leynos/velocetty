/**
 * @file Verify rapid replay command arguments without loading Electron or Playwright.
 */
import {describe, expect, test} from 'bun:test';
import {parseRapidArguments} from '../runtime-smoke/rapid-arguments';

describe('rapid replay arguments', () => {
  test('defaults to a visible reference run', () => {
    expect(parseRapidArguments(['evidence/rapid'])).toEqual({destination: 'evidence/rapid', mode: 'visible'});
  });

  test.each(['visible', 'hidden', 'minimized', 'over-pool'] as const)('accepts %s mode', (mode) => {
    expect(parseRapidArguments(['evidence/rapid', mode])).toEqual({destination: 'evidence/rapid', mode});
  });

  test('rejects a missing destination', () => {
    expect(() => parseRapidArguments([])).toThrow('Pass an evidence directory');
  });

  test('rejects extra arguments even when the first extra is empty', () => {
    for (const extra of [['extra'], [''], ['', 'unexpected']]) {
      expect(() => parseRapidArguments(['evidence/rapid', 'visible', ...extra])).toThrow(
        'Pass an evidence directory and at most one mode'
      );
    }
  });

  test('rejects an unknown mode', () => {
    expect(() => parseRapidArguments(['evidence/rapid', 'background'])).toThrow('Unknown rapid mode: background');
  });
});
