/**
 * @file The diagnostic-to-key predicate's path-boundary rule.
 *
 * The predicate decides whether a schema problem blocks a settings edit, so a
 * key that merely shares a prefix with another must not match. These cases pin
 * equality, a descendant, a sibling prefix, and an unrelated key.
 */
import {expect, test} from 'bun:test';

import {concernsKeyPath} from '../../app/config/key-concerns';

test('a diagnostic at the key concerns it', () => {
  expect(concernsKeyPath('/config/fontSize', '/config/fontSize')).toBe(true);
});

test('a diagnostic below the key concerns it', () => {
  expect(concernsKeyPath('/config/shell/args', '/config/shell')).toBe(true);
});

test('a sibling that shares the prefix does not concern the key', () => {
  expect(concernsKeyPath('/config/shellExtra', '/config/shell')).toBe(false);
  expect(concernsKeyPath('/config/fontSizeX', '/config/fontSize')).toBe(false);
});

test('an unrelated key does not concern it', () => {
  expect(concernsKeyPath('/config/fontSize', '/config/shell')).toBe(false);
});
