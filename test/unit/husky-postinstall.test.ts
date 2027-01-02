/** @file Keep hook setup on the argument-free Husky 9 command. */
import {expect, test} from 'bun:test';

import {scripts} from '../../package.json';

test('postinstall sets up Husky without the deprecated install argument', () => {
  const hookCommands = scripts.postinstall.split(' && ').filter((command) => command.includes('husky'));
  expect(hookCommands).toEqual(['bun node_modules/husky/bin.mjs']);
});
