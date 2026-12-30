/** @file Verify context-menu Copy uses the clicked pane's captured selection. */
import {expect, test} from 'bun:test';
import {bindSelectionCopy} from '../../app/ui/selection-copy';

test('Copy writes the captured pane text while preserving other menu actions', () => {
  const writes: string[] = [];
  const paste = {role: 'paste' as const};
  const items = [{role: 'copy' as const, accelerator: 'CommandOrControl+C'}, paste];
  let selection = 'source pane';
  const [copy, preservedPaste] = bindSelectionCopy(items, selection, (text) => writes.push(text));
  selection = 'active sibling';

  expect(copy.label).toBe('Copy');
  expect(copy.accelerator).toBe('CommandOrControl+C');
  expect(copy).not.toHaveProperty('role');
  expect(preservedPaste).toBe(paste);
  if (!copy.click) throw new Error('Copy action is missing');
  Reflect.apply(copy.click, copy, []);
  expect(writes).toEqual(['source pane']);
  expect(selection).toBe('active sibling');
});
