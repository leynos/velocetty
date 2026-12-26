/** @file Compares the shipped scanner and pure specification with a sticky-regex oracle. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {classTokensSpec, scanClassTokens, type ClassToken} from '../../app/config/custom-css/css-class-tokens';

const comment = /\/\*[\s\S]*?(?:\*\/|$)/y;
const doubleString = /"(?:\\[\s\S]|[^"\\\r\n\f])*"?/y;
const singleString = /'(?:\\[\s\S]|[^'\\\r\n\f])*'?/y;
const urlStart = /url\(/iy;
const urlBody = /[^)]*\)?/y;
const classToken = /\.(-?[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\-\u0080-\uFFFF]*)/y;
const precedingUrlBoundary = /[A-Za-z0-9_\-\u0080-\uFFFF\\]/;

const matchAt = (pattern: RegExp, css: string, index: number): RegExpExecArray | null => {
  pattern.lastIndex = index;
  return pattern.exec(css);
};

const skipQuotedString = (css: string, index: number): number => {
  const pattern = css[index] === '"' ? doubleString : singleString;
  return matchAt(pattern, css, index)?.index === index ? pattern.lastIndex : index + 1;
};

function skipUrl(css: string, index: number) {
  if (!matchAt(urlStart, css, index)) return index;
  if (index > 0 && precedingUrlBoundary.test(css[index - 1] ?? '')) return index;
  let cursor = urlStart.lastIndex;
  while (cursor < css.length && /[\t\n\f\r ]/.test(css[cursor] ?? '')) cursor += 1;
  if (css[cursor] === '"' || css[cursor] === "'") return cursor;
  matchAt(urlBody, css, cursor);
  return urlBody.lastIndex;
}

const isQuote = (unit: string) => unit === '"' || unit === "'";

/** Independently skips CSS lexical containers and matches classes with sticky regexes. */
const referenceTokens = (css: string): ClassToken[] => {
  const tokens: ClassToken[] = [];
  let index = 0;
  while (index < css.length) {
    const commentMatch = matchAt(comment, css, index);
    if (commentMatch) {
      index = comment.lastIndex;
      continue;
    }
    const current = css[index];
    if (isQuote(current)) {
      index = skipQuotedString(css, index);
      continue;
    }
    if (current === '\\') {
      index += 2;
      continue;
    }
    const afterUrl = skipUrl(css, index);
    if (afterUrl !== index) {
      index = afterUrl;
      continue;
    }
    const tokenMatch = matchAt(classToken, css, index);
    if (tokenMatch && css[classToken.lastIndex] !== '\\') {
      tokens.push({name: tokenMatch[1], start: index});
    }
    index += 1;
  }
  return tokens;
};

const alphabet = [
  '/',
  '*',
  '"',
  "'",
  '\\',
  'u',
  'r',
  'l',
  'U',
  '(',
  ')',
  '.',
  'a',
  '_',
  '-',
  '0',
  'é',
  ' ',
  '\n',
  '😀'
];
const stylesheet = fc.array(fc.constantFrom(...alphabet), {minLength: 0, maxLength: 70}).map((parts) => parts.join(''));

test('scanner and specification agree with an independent sticky-regex lexer', () => {
  fc.assert(
    fc.property(stylesheet, (css) => {
      const expected = referenceTokens(css);
      expect(classTokensSpec(css, css.length)).toEqual(expected);
      expect(scanClassTokens(css)).toEqual(expected);
    }),
    {numRuns: process.env.CSS_SCANNER_STRESS === '1' ? 10_000 : 100, seed: 20_261_226}
  );
});
