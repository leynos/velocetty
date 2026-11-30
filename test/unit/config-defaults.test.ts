/**
 * @file The projection from the import query's defaults to the settings tab's.
 *
 * The settings service needs the bundled `config` object, not the whole
 * defaults document. These cases pin both branches: a real object, and a value
 * that is not one, which must not be handed on.
 */
import {expect, test} from 'bun:test';

import {defaultsConfigOf, type DefaultsQuery} from '../../app/config/config-defaults';

const queryOf = (config: unknown): DefaultsQuery => ({defaults: {config}});

test('an object config is returned as the defaults', () => {
  expect(defaultsConfigOf(queryOf({fontSize: 12, shell: '/bin/bash'}))).toEqual({fontSize: 12, shell: '/bin/bash'});
});

test('a non-object config becomes an empty object', () => {
  expect(defaultsConfigOf(queryOf(12))).toEqual({});
  expect(defaultsConfigOf(queryOf(null))).toEqual({});
});
