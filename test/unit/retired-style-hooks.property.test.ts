/** @file Checks exact retired-hook reporting against generated CSS placements. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {findRetiredStyleHooks, RETIRED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';

type Placement = 'selector' | 'value' | 'comment' | 'string' | 'url' | 'prefix' | 'case';
type PlacedFragment = {readonly fragment: string; readonly isLive: boolean};
const placements: readonly Placement[] = ['selector', 'value', 'comment', 'string', 'url', 'prefix', 'case'];
const names = RETIRED_STYLE_HOOKS.map(({className}) => className);

const place = (name: string, placement: Placement): PlacedFragment => {
  switch (placement) {
    case 'selector': {
      return {fragment: `.${name}{}`, isLive: true};
    }
    case 'value': {
      return {fragment: `a{content:.${name}}`, isLive: true};
    }
    case 'comment': {
      return {fragment: `/* .${name} */`, isLive: false};
    }
    case 'string': {
      return {fragment: `" .${name} "`, isLive: false};
    }
    case 'url': {
      return {fragment: `url(.${name})`, isLive: false};
    }
    case 'prefix': {
      return {fragment: `.${name}XYZ{}`, isLive: false};
    }
    case 'case': {
      return {fragment: `.${name.slice(0, 1).toUpperCase()}${name.slice(1)}{}`, isLive: false};
    }
  }
};

test('reports exactly the lexically live placements of every retired name', () => {
  const choices = fc.array(fc.constantFrom(...placements), {minLength: names.length, maxLength: names.length});
  fc.assert(
    fc.property(choices, (selection) => {
      expect(selection).toHaveLength(names.length);
      const fragments = names.map((name, index) => place(name, selection[index] ?? 'selector'));
      const css = fragments.map(({fragment}) => fragment).join(';\n');
      const expected = names.filter((_, index) => fragments[index]?.isLive);
      expect(findRetiredStyleHooks(css).map(({hook}) => hook.className)).toEqual(expected);
    }),
    {numRuns: process.env.CSS_SCANNER_STRESS === '1' ? 10_000 : 100, seed: 20_261_227}
  );
});
