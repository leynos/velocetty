/** @file Protect the CSS clipping boundary between overflowing tab titles and the profile menu. */
import {expect, test} from 'bun:test';
import {parse} from 'postcss';

test('only the tab list clips overflowing titles so the sibling profile menu can extend below it', async () => {
  const file = new URL('../../lib/components/tabs.module.css', import.meta.url);
  const styles = parse(await Bun.file(file).text());
  const clipped = new Set<string>();
  styles.walkDecls('overflow', (declaration) => {
    const rule = declaration.parent;
    if (rule?.type !== 'rule' || declaration.value !== 'hidden') return;
    for (const selector of rule.selectors) clipped.add(selector);
  });
  expect(clipped.has('.tabsNav')).toBe(false);
  expect(clipped.has('.tabsList')).toBe(true);
  expect(clipped.has('.tabsTitle')).toBe(true);
});
