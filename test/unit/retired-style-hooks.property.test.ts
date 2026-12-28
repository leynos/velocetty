/** @file Checks exact retired-hook reporting against generated CSS placements. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {
  introducedHooks,
  findRetiredStyleHooks,
  RETIRED_STYLE_HOOKS
} from '../../app/config/custom-css/retired-style-hooks';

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

// Shuffle the whole registry and a balanced set of contexts independently.
// Every case exercises the full vocabulary, including negative placements.
const shuffled = <T>(items: readonly T[]) =>
  fc.shuffledSubarray([...items], {minLength: items.length, maxLength: items.length});
const contexts = names.map((_, index) => placements[index % placements.length] ?? 'selector');

test('reports each live retired name once in order of first occurrence', () => {
  fc.assert(
    fc.property(shuffled(names), shuffled(contexts), (order, selection) => {
      expect(new Set(selection)).toEqual(new Set(placements));
      const fragments = order.map((name, index) => place(name, selection[index] ?? 'selector'));
      const css = fragments.map(({fragment}) => fragment).join(';\n');
      const expected = order.filter((_, index) => fragments[index]?.isLive);
      // Repeating the sheet makes every live name a duplicate.
      expect(findRetiredStyleHooks(`${css};\n${css}`).map(({hook}) => hook.className)).toEqual(expected);
    }),
    {numRuns: process.env.CSS_SCANNER_STRESS === '1' ? 10_000 : 100, seed: 20_261_227}
  );
});

test('attribution consumes reordered and reformatted rules exactly once', () => {
  const rule = fc.constantFrom(...names);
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
