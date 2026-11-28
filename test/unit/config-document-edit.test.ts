/**
 * @file The pure edit rules the config writer applies before any I/O.
 *
 * `editConfigDocument` is the writer's decision without a file system: given a
 * document, an edit, and the caller's guard, it answers the edited text or the
 * refusal. These cases pin each refusal the writer relies on.
 */
import {expect, test} from 'bun:test';
import JSON5 from 'json5';

import {editConfigDocument, parseDocument} from '../../app/config/config-document-edit';
import {isNumber} from '../../app/utils/runtime-guards';
import {json5Document, type Json5Document} from '../../app/config/json5';

import type {ConfigWriteGuard} from '../../app/config/config-write-types';

const allowAll: ConfigWriteGuard = {checkPolicy: () => []};
const refuseNumbers: ConfigWriteGuard = {
  checkPolicy: (_path, value) => (isNumber(value) ? [{path: '/config/x', message: 'no', suggestedFix: ''}] : [])
};

const doc = (text: string): Json5Document => json5Document(text);

test('a set returns the edited text', () => {
  const result = editConfigDocument(
    doc('{config: {}}'),
    {kind: 'set', path: ['config', 'fontSize'], value: 16},
    allowAll
  );

  expect(result.kind).toBe('edited');
  if (result.kind === 'edited') {
    expect(JSON5.parse(result.text)).toEqual({config: {fontSize: 16}});
  }
});

test('a remove returns the document without the key', () => {
  const result = editConfigDocument(
    doc('{config: {fontSize: 14}}'),
    {kind: 'remove', path: ['config', 'fontSize']},
    allowAll
  );

  expect(result.kind).toBe('edited');
  if (result.kind === 'edited') {
    expect(JSON5.parse(result.text)).toEqual({config: {}});
  }
});

test('a policy refusal carries its diagnostics', () => {
  const result = editConfigDocument(
    doc('{config: {}}'),
    {kind: 'set', path: ['config', 'fontSize'], value: 16},
    refuseNumbers
  );

  expect(result).toMatchObject({kind: 'refused', reason: 'not-editable'});
  expect(result.kind === 'refused' ? result.diagnostics : undefined).toHaveLength(1);
});

test('a duplicate key is refused rather than edited', () => {
  const result = editConfigDocument(
    doc('{config: {fontSize: 14}, config: {fontSize: 16}}'),
    {kind: 'set', path: ['config', 'fontSize'], value: 20},
    allowAll
  );

  expect(result).toEqual({kind: 'refused', reason: 'duplicate-key'});
});

test('a missing path is an edit failure', () => {
  const result = editConfigDocument(doc('{config: {}}'), {kind: 'remove', path: ['config', 'fontSize']}, allowAll);

  expect(result).toEqual({kind: 'refused', reason: 'edit-failed'});
});

test('parseDocument answers null for text JSON5 cannot parse', () => {
  expect(parseDocument(doc('{config: {'))).toBeNull();
  expect(parseDocument(doc('{config: {}}'))).toEqual({config: {}});
});
