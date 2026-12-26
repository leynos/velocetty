/** @file Verify the Launch Services argument boundary without starting an application. */
import {expect, test} from 'bun:test';

import {macOpenArguments} from '../../cli/launch';

test('Launch Services receives each resolved path as one literal argument', () => {
  const paths = ['/Users/a b', '/tmp/a,b', '/tmp/it\'s "quoted"', '/tmp/$name & notes'];
  expect(macOpenArguments('darwin', false, paths)).toEqual(['-b', 'co.zeit.hyper', ...paths]);
  expect(macOpenArguments('darwin', false, [])).toEqual(['-b', 'co.zeit.hyper']);
});

test('verbose macOS and other platforms retain direct execution', () => {
  expect(macOpenArguments('darwin', true, ['/a'])).toBeUndefined();
  expect(macOpenArguments('linux', false, ['/a'])).toBeUndefined();
  expect(macOpenArguments('win32', false, [])).toBeUndefined();
});
