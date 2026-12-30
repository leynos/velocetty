/** @file Checks CSS tokens against a sticky-regex oracle and verifies their downstream attribution and reporting. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {introducedHooks, RETIRED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {classTokensSpec, scanClassTokens, type ClassToken} from '../../app/config/custom-css/css-class-tokens';

const comment = /\/\*[\s\S]*?(?:\*\/|$)/y;
const doubleString = /"(?:\\[\s\S]|[^"\\\r\n\f])*"?/y;
const singleString = /'(?:\\[\s\S]|[^'\\\r\n\f])*'?/y;
const urlStart = /url\(/iy;
const urlBody = /(?:\\[\s\S]|[^\\)])*(?:\)|\\)?/y;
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
  'url(',
  String.raw`\)`,
  '.tab_tab',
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

const cases = [
  {name: 'two slashes leave selectors live', css: '// .tab_tab', expected: ['tab_tab']},
  {name: 'parenthesis inside quoted URL', css: "url(').tab_tab') .live", expected: ['live']},
  {name: 'adjacent classes', css: '.a.b', expected: ['a', 'b']},
  {name: 'declaration values are lexical matches', css: 'a { content: .tab_tab; }', expected: ['tab_tab']},
  {name: 'block comments', css: '/* .tab_tab */ .header_header', expected: ['header_header']},
  {name: 'unterminated comments', css: '/* .tab_tab', expected: []},
  {name: 'double quoted strings', css: '".tab_tab" .header_header', expected: ['header_header']},
  {name: 'single quoted strings', css: "'.tab_tab' .header_header", expected: ['header_header']},
  {name: 'escaped quotes', css: '"x\\".tab_tab" .header_header', expected: ['header_header']},
  {name: 'empty URLs end before the next selector', css: 'url().tab_tab{}', expected: ['tab_tab']},
  {name: 'whitespace-only URLs', css: 'url(  ).tab_tab{}', expected: ['tab_tab']},
  {name: 'unquoted URLs', css: 'url(.tab_tab) .header_header', expected: ['header_header']},
  {name: 'escaped URL close', css: 'url(a\\).tab_tab).live', expected: ['live']},
  {name: 'escaped initial URL close', css: 'URL(  \\).tab_tab).live', expected: ['live']},
  {name: 'paired URL escapes leave the close live', css: 'url(a\\\\).live', expected: ['live']},
  {name: 'unterminated escaped URL', css: 'url(\\).tab_tab\\', expected: []},
  {name: 'case insensitive URLs', css: 'URL(.tab_tab) .header_header', expected: ['header_header']},
  {name: 'quoted URLs', css: 'url(".tab_tab") .header_header', expected: ['header_header']},
  {name: 'normal escapes', css: '\\.tab_tab .header_header', expected: ['header_header']},
  {name: 'non ASCII identifiers', css: '.éclair', expected: ['éclair']},
  {name: 'hyphen identifier start', css: '.-accent', expected: ['-accent']},
  {name: 'hyphen followed by a digit', css: '.-1accent', expected: []},
  {name: 'identifier followed by an escape', css: '.tab\\_tab', expected: []},
  {name: 'trailing slash and dot', css: '/ .', expected: []}
] as const;

for (const {name, css, expected} of cases) {
  test(name, () => {
    expect(scanClassTokens(css)).toEqual(referenceTokens(css));
    expect(scanClassTokens(css).map(({name: tokenName}) => tokenName)).toEqual([...expected]);
    expect(classTokensSpec(css, css.length).map(({name: tokenName}) => tokenName)).toEqual([...expected]);
  });
}

test('long identifiers use a bounded call stack', () => {
  const name = 'a'.repeat(100_000);
  expect(scanClassTokens('.' + name)).toEqual([{name, start: 0}]);
});

test('attribution consumes reordered and reformatted rules exactly once', () => {
  const rule = fc.constantFrom(...RETIRED_STYLE_HOOKS.map(({className}) => className));
  fc.assert(
    fc.property(fc.array(rule, {maxLength: 8}), rule, (others, duplicate) => {
      const selected = [duplicate, ...others];
      const css = selected.map((name) => `.${name}{color:red}`).join('');
      const reordered = selected
        .toReversed()
        .map((name) => `.${name}{color:red}`)
        .join('');
      const formatted = selected.map((name) => `.${name} /* layout */ { color : red }`).join(' ');
      expect(introducedHooks(css, css)).toEqual([]);
      expect(introducedHooks(css, reordered)).toEqual([]);
      expect(introducedHooks(css, formatted)).toEqual([]);
      expect(introducedHooks(css, `${reordered}.${duplicate}{color:red}`)).toEqual([duplicate]);
    }),
    {numRuns: process.env.CSS_SCANNER_STRESS === '1' ? 10_000 : 100, seed: 20_261_227}
  );
});

function expectedNames(last: readonly string[], next: readonly string[]) {
  const changed = last.length !== next.length || next.some((name, i) => name !== last[i]);
  return changed && next.length > 0 ? next : undefined;
}

test('legacy and plug-in findings rearm independently across changes, removal and reload', () => {
  const event = fc.record({
    source: fc.constantFrom('legacy', 'first', 'second'),
    names: fc.array(fc.constantFrom('tab_tab', 'header_header', 'term_term'), {maxLength: 5}),
    unload: fc.boolean()
  });
  fc.assert(
    fc.property(fc.array(event, {minLength: 1, maxLength: 40}), (history) => {
      const reporter = createCustomCssAdvisoryReporter();
      const previous = new Map<string, readonly string[]>();
      for (const {source, names, unload} of history) {
        if (unload && source !== 'legacy') {
          reporter.forgetPlugin(source);
          previous.delete(source);
          continue;
        }
        const unique = [...new Set(names)].toSorted();
        const last = previous.get(source) ?? [];
        const decision =
          source === 'legacy' ? reporter.reportLegacy(unique) : reporter.reportPluginHooks(source, names);
        expect(decision?.names).toEqual(expectedNames(last, unique));
        previous.set(source, unique);
      }
    }),
    {numRuns: fastCheckRunCount(), seed: 20_261_228}
  );
});
