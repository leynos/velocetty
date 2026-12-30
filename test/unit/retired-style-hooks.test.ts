/** @file Checks retired-hook registry integrity and exact lexical findings. */
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {expect, test} from 'bun:test';
import stylis from 'stylis';

import {scanClassTokens} from '../../app/config/custom-css/css-class-tokens';
import {
  findRetiredStyleHooks,
  RETIRED_STYLE_HOOKS,
  SUPPORTED_STYLE_HOOKS
} from '../../app/config/custom-css/retired-style-hooks';

const generatedNames = (): Set<string> => {
  const names = new Set<string>();
  for (const directory of ['../../lib/components/', '../../lib/containers/']) {
    const directoryUrl = new URL(directory, import.meta.url);
    for (const file of readdirSync(directoryUrl).filter((name) => name.endsWith('.module.css'))) {
      const stem = path.basename(file, '.module.css');
      const css = readFileSync(new URL(file, directoryUrl), 'utf8');
      for (const token of scanClassTokens(css)) names.add(`${stem}_${token.name}`);
    }
  }
  return names;
};

test('supported hooks are the six published Velocetty selectors', () => {
  expect(SUPPORTED_STYLE_HOOKS.map(({selector}) => selector)).toEqual([
    '#hyper',
    '.fullScreen',
    '.term_fit',
    '.term_term',
    '.term_active',
    '.term_wrapper'
  ]);
});

test('the application migration targets the existing root exactly once', () => {
  const guidance = findRetiredStyleHooks('.hyper_main{}').at(0)?.hook.guidance;
  const root = guidance?.match(/^Use (\S+) for the application root/)?.at(1);
  expect(root).toBe('&');
  expect(stylis('#hyper', `${root} { color: red; }`)).toBe('#hyper{color:red;}');
});

test('retired names are well formed and distinct from supported and generated names', () => {
  const names = RETIRED_STYLE_HOOKS.map(({className}) => className);
  const supported = new Set(SUPPORTED_STYLE_HOOKS.map(({selector}) => selector.slice(1)));
  const generated = generatedNames();
  const guide = readFileSync(new URL('../../docs/migration-custom-css.md', import.meta.url), 'utf8');
  const list = guide.split('## All retired class names')[1]?.split('## ')[0] ?? '';
  const documented = Array.from(list.matchAll(/`\.([\w]+)`/g), ([, name]) => name);
  expect(names.toSorted()).toEqual(documented.toSorted());
  expect(names).toHaveLength(53);
  expect(new Set(names).size).toBe(names.length);
  for (const name of names) {
    expect(name).toMatch(/^[a-z]+_[A-Za-z]+(?:_(?:horizontal|vertical))?$/);
    expect(supported.has(name)).toBe(false);
    expect(generated.has(name)).toBe(false);
  }
});

test('retired hooks are reported once, at their first exact live occurrence', () => {
  const css = '/* .tab_tab */ .tab_tabTab .tab_textActive .tab_tab .tab_tab .header_header';
  expect(findRetiredStyleHooks(css).map(({hook, firstStart}) => [hook.className, firstStart])).toEqual([
    ['tab_textActive', css.indexOf('.tab_textActive')],
    ['tab_tab', css.indexOf('.tab_tab ', css.indexOf('*/'))],
    ['header_header', css.indexOf('.header_header')]
  ]);
});

test('a generated-name prefix, string, and URL do not produce findings', () => {
  expect(findRetiredStyleHooks('.tab_tabTab " .tab_tab " url(.header_header)')).toEqual([]);
});

test('the orientation suffixes emitted by the former split pane are retired', () => {
  for (const element of ['panes', 'divider']) {
    for (const direction of ['horizontal', 'vertical']) {
      const name = `splitpane_${element}_${direction}`;
      expect(findRetiredStyleHooks(`.${name} {}`).map(({hook}) => hook.className)).toEqual([name]);
    }
  }
});
