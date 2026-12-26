/**
 * @file The write policy's adapter copy of the terminal colour grammar.
 *
 * The main process cannot import the renderer's validator, so the policy keeps
 * a copy of the grammar `color-string` accepts. These cases pin the copy's
 * boundary directly, and the parity suite holds it against the renderer's.
 */
import {expect, test} from 'bun:test';

import {checkWritePolicy, isTerminalColourValue} from '../../app/settings/settings-write-policy';

const accepted = ['#fff', '#ffffff', '#ffffffff', 'rgb(1, 2, 3)', 'rgba(1, 2, 3, 0.5)', 'rgb(10% 20% 30%)'];
const refused = ['rgb(1.5, 2, 3)', 'rgb(1, 20%, 30%)', 'RGB(1, 2, 3)', 'rgb(+)', 'rgba(,,,)', 'not-a-colour'];

test('the terminal colour grammar accepts the shapes color-string parses', () => {
  for (const value of accepted) {
    expect(isTerminalColourValue(value)).toBe(true);
  }
});

test('the terminal colour grammar refuses decimal, mixed-unit, and uppercase forms', () => {
  for (const value of refused) {
    expect(isTerminalColourValue(value)).toBe(false);
  }
});

test('the colour setting rule uses the terminal grammar', () => {
  expect(checkWritePolicy('foregroundColor', '#123456')).toEqual([]);
  expect(checkWritePolicy('foregroundColor', 'rgb(1, 20%, 30%)')[0]?.path).toBe('/config/foregroundColor');
});
