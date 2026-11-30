/**
 * @file The pure edit rules the config writer applies before any I/O.
 *
 * `editConfigDocument` is the writer's decision without a file system: given a
 * document, an edit, and the caller's guard, it answers the edited text or the
 * refusal. The scenarios below are one table of documents and edits, so a new
 * refusal is one row rather than a new test body.
 */
import {expect, test} from 'bun:test';
import JSON5 from 'json5';

import {editConfigDocument, parseDocument} from '../../app/config/config-document-edit';
import {isNumber} from '../../app/utils/runtime-guards';
import {json5Document, type Json5Document} from '../../app/config/json5';

import type {ConfigEditRequest, ConfigWriteGuard} from '../../app/config/config-write-types';
import type {JsonValue} from '@shared/types/json';

const allowAll: ConfigWriteGuard = {checkPolicy: () => []};
const refuseNumbers: ConfigWriteGuard = {
  checkPolicy: (_path, value) => (isNumber(value) ? [{path: '/config/x', message: 'no', suggestedFix: ''}] : [])
};

const doc = (text: string): Json5Document => json5Document(text);

type Scenario = {
  readonly name: string;
  readonly text: string;
  readonly edit: ConfigEditRequest;
  readonly guard?: ConfigWriteGuard;
  /** The parsed result when the edit succeeds. */
  readonly editedTo?: JsonValue;
  /** The refusal reason when it does not. */
  readonly refused?: string;
  readonly hasDiagnostics?: boolean;
};

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'a set returns the edited text',
    text: '{config: {}}',
    edit: {kind: 'set', path: ['config', 'fontSize'], value: 16},
    editedTo: {config: {fontSize: 16}}
  },
  {
    name: 'a set with unsorted object keys is accepted',
    text: '{config: {plugins: {demo: {enabled: true}}}}',
    edit: {kind: 'set', path: ['config', 'plugins', 'demo'], value: {zebra: 1, alpha: 2}},
    editedTo: {config: {plugins: {demo: {alpha: 2, zebra: 1}}}}
  },
  {
    name: 'a remove returns the document without the key',
    text: '{config: {fontSize: 14}}',
    edit: {kind: 'remove', path: ['config', 'fontSize']},
    editedTo: {config: {}}
  },
  {
    name: 'a policy refusal carries its diagnostics',
    text: '{config: {}}',
    edit: {kind: 'set', path: ['config', 'fontSize'], value: 16},
    guard: refuseNumbers,
    refused: 'not-editable',
    hasDiagnostics: true
  },
  {
    name: 'a duplicate key is refused rather than edited',
    text: '{config: {fontSize: 14}, config: {fontSize: 16}}',
    edit: {kind: 'set', path: ['config', 'fontSize'], value: 20},
    refused: 'duplicate-key'
  },
  {
    name: 'a missing path is an edit failure',
    text: '{config: {}}',
    edit: {kind: 'remove', path: ['config', 'fontSize']},
    refused: 'edit-failed'
  }
];

for (const scenario of SCENARIOS) {
  test(scenario.name, () => {
    const result = editConfigDocument(doc(scenario.text), scenario.edit, scenario.guard ?? allowAll);

    if (scenario.editedTo !== undefined) {
      expect(result.kind).toBe('edited');
      if (result.kind === 'edited') {
        expect(JSON5.parse(result.text)).toEqual(scenario.editedTo);
      }
      return;
    }
    expect(result).toMatchObject({kind: 'refused', reason: scenario.refused});
    if (scenario.hasDiagnostics === true && result.kind === 'refused') {
      expect(result.diagnostics).toHaveLength(1);
    }
  });
}

test('parseDocument answers null for text JSON5 cannot parse', () => {
  expect(parseDocument(doc('{config: {'))).toBeNull();
  expect(parseDocument(doc('{config: {}}'))).toEqual({config: {}});
});
