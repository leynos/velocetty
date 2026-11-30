/**
 * @file The write-time bounds the terminal itself rejects.
 *
 * xterm 5.3.0 throws when `lineHeight` drops below 1, and a fractional
 * `scrollback` reaches a `CircularList` array length. The load schema keeps
 * accepting both, so these rules are the settings tab's stricter boundary.
 */
import {expect, test} from 'bun:test';

import {checkWritePolicy} from '../../app/settings/settings-write-policy';
import {buildCorePanelModel} from '../../lib/settings/core-catalogue';
import {coerceInput} from '../../lib/settings/coerce';

import type {ControlDescriptor} from '../../lib/settings/panel-model';

const controlFor = (key: string): ControlDescriptor => {
  for (const section of buildCorePanelModel().sections) {
    for (const field of section.fields) {
      if (field.label.kind === 'key' && field.label.key === key) {
        return field.control;
      }
    }
  }
  throw new Error(`no control for ${key}`);
};

test('lineHeight below 1 is refused and a fractional value at or above 1 passes', () => {
  expect(checkWritePolicy('lineHeight', 0.9)[0]?.path).toBe('/config/lineHeight');
  expect(checkWritePolicy('lineHeight', 1.2)).toEqual([]);
});

test('fractional scrollback is refused and a whole number passes', () => {
  expect(checkWritePolicy('scrollback', 1000.5)[0]?.path).toBe('/config/scrollback');
  expect(checkWritePolicy('scrollback', 1000)).toEqual([]);
});

test('the controls enforce the same two bounds before submission', () => {
  expect(coerceInput(controlFor('lineHeight'), '0.9')).toMatchObject({ok: false});
  expect(coerceInput(controlFor('lineHeight'), '1.2')).toMatchObject({ok: true});
  expect(coerceInput(controlFor('scrollback'), '1000.5')).toMatchObject({
    ok: false,
    failure: {reason: 'not-an-integer'}
  });
  expect(coerceInput(controlFor('scrollback'), '1000')).toMatchObject({ok: true});
});
