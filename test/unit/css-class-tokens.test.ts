/** @file Examples for the CSS class-token scanner and its lexical specification. */
import {expect, test} from 'bun:test';

import {classTokensSpec, scanClassTokens} from '../../app/config/custom-css/css-class-tokens';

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
  {name: 'unquoted URLs', css: 'url(.tab_tab) .header_header', expected: ['header_header']},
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
    expect(scanClassTokens(css).map(({name: tokenName}) => tokenName)).toEqual([...expected]);
    expect(classTokensSpec(css, css.length).map(({name: tokenName}) => tokenName)).toEqual([...expected]);
  });
}

test('long identifiers use a bounded call stack', () => {
  const name = 'a'.repeat(100_000);
  expect(scanClassTokens('.' + name)).toEqual([{name, start: 0}]);
});
