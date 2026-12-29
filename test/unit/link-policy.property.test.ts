/** @file Keep the separately packaged main and renderer link contracts aligned. */
import {setupHappyDom} from '../testUtils/happy-dom';
import {detectedWebLinks} from '../../lib/utils/terminal-web-links';
import {linkAt} from '../../lib/utils/xterm-link-hit';
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {linkTarget, validWebUrl, visibleLinkText} from '@shared/types/links';
import {externalLinkTarget, externalWebUrl} from '../../app/ui/external-link-target';
import {webUrl} from '../../app/utils/web-url';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const options = {numRuns: fastCheckRunCount()};
const text = fc.string({unit: 'grapheme'});
const destination = fc.oneof(text, fc.webUrl());
const url = 'https://example.org/';
const control = fc
  .oneof(fc.integer({min: 0, max: 31}), fc.integer({min: 127, max: 159}))
  .map((code) => String.fromCodePoint(code));

test('main and renderer accept the same destinations and reject all control characters', () => {
  fc.assert(
    fc.property(destination, control, (value, character) => {
      const accepted = validWebUrl(value);
      expect(externalWebUrl(value)).toBe(accepted);
      if (accepted !== null) expect(accepted).toBe(value);
      const invalid = url + character;
      expect(validWebUrl(invalid)).toBeNull();
      expect(externalWebUrl(invalid)).toBeNull();
      expect(webUrl(invalid)).toBeUndefined();
    }),
    options
  );
});

test('visible labels round-trip and both boundaries reject control-bearing payloads', () => {
  fc.assert(
    fc.property(text, control, (value, character) => {
      const label = visibleLinkText(value + character);
      expect(label).not.toMatch(/\p{Cc}/u);
      expect(visibleLinkText(label)).toBe(label);
      if (!/\p{Cc}/u.test(value)) expect(label).toBe(value);
      const target = {kind: 'anchor', url, text: label} as const;
      for (const validate of [linkTarget, externalLinkTarget]) {
        expect(validate(target)).toEqual(target);
        expect(validate({...target, text: label + character})).toBeNull();
        expect(validate({...target, url: 'file:///private'})).toBeNull();
      }
    }),
    options
  );
});

test('wrapped link containment includes the endpoints in row-major order', () => {
  const cell = fc.integer({min: 0, max: 239});
  fc.assert(
    fc.property(fc.integer({min: 2, max: 80}), cell, cell, cell, (cols, a, b, pointer) => {
      const coordinate = (index: number) => ({x: (index % cols) + 1, y: Math.floor(index / cols) + 1});
      const first = Math.min(a, b);
      const last = Math.max(a, b);
      const range = {start: coordinate(first), end: coordinate(last)};
      const {x, y} = coordinate(pointer);
      expect(linkAt(range, x, y, cols)).toBe(first <= pointer && pointer <= last);
    }),
    options
  );
});

const bytes = (min: number, max: number) => fc.integer({min, max}).map((code) => String.fromCodePoint(code));
test('visible labels omit complete CSI sequences across parameter and final bytes', () => {
  const parameters = fc.array(bytes(48, 63), {maxLength: 24});
  fc.assert(
    fc.property(parameters, bytes(64, 126), control, (params, final, character) => {
      const label = visibleLinkText(`before\x1B[${params.join('')}${final}${character}after`);
      expect(label).toBe('beforeafter');
      expect(label).not.toMatch(/\p{Cc}/u);
    }),
    options
  );
});

test('plain links preserve literal punctuation inside generated prose delimiters', async () => {
  const cleanup = await setupHappyDom();
  try {
    const {Terminal} = await import('@xterm/xterm');
    const pairs = fc.array(fc.constantFrom('()', '[]', '{}', "''", '``'), {maxLength: 7});
    const punctuation = fc.array(fc.constantFrom('.', ',', '!', '?', ';', ':'), {maxLength: 6});
    await fc.assert(
      fc.asyncProperty(pairs, punctuation, punctuation, async (wrappers, literal, sentence) => {
        // Construct the destination first so the oracle never has to parse prose.
        const target = url + 'a(b)?x=1' + literal.join('');
        const prefix = wrappers.map((pair) => pair.charAt(0)).join('');
        const suffix = wrappers
          .map((pair) => pair.charAt(1))
          .toReversed()
          .join('');
        const trailing = wrappers.length > 0 ? sentence.join('') : '';
        const terminal = new Terminal({cols: 17});
        try {
          await new Promise<void>((resolve) => terminal.write(prefix + target + suffix + trailing, resolve));
          const links = detectedWebLinks(terminal, 1, () => {});
          expect(links.map((link) => link.text)).toEqual([target]);
        } finally {
          terminal.dispose();
        }
      }),
      options
    );
  } finally {
    cleanup();
  }
});
