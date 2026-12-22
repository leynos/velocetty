/** @file Output IPC validation and UID-prefix byte framing at the transport edge. */
import {expect, test} from 'bun:test';
import {
  parseOutputAcknowledgement,
  parseOutputRestoreRequest,
  sessionOutputByteLength
} from '../../../app/session-output-protocol';
import type {BackpressureWarning} from '../../../app/runtime/output-diagnostics';
import {asSessionId} from '../../../app/utils/shared-ids';

const uid = asSessionId('33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2');

test('valid acknowledgements and restore requests return only typed protocol fields', () => {
  const warnings: BackpressureWarning[] = [];
  const diagnostics = {recordRejectedIpc: (warning: BackpressureWarning) => warnings.push(warning)};
  expect(parseOutputAcknowledgement({uid, bytes: 12, content: 'excluded'}, diagnostics)).toEqual({uid, bytes: 12});
  expect(parseOutputRestoreRequest({uid, token: 0, content: 'excluded'}, diagnostics)).toEqual({uid, token: 0});
  expect(warnings).toEqual([]);
});

test('invalid payload reporting retains only a validated UID and category', () => {
  const warnings: BackpressureWarning[] = [];
  const diagnostics = {recordRejectedIpc: (warning: BackpressureWarning) => warnings.push(warning)};
  const invalidValues = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 'secret-offset'];
  for (const invalid of invalidValues) {
    expect(parseOutputAcknowledgement({uid, bytes: invalid, content: 'secret-content'}, diagnostics)).toBeUndefined();
    expect(parseOutputRestoreRequest({uid, token: invalid}, diagnostics)).toBeUndefined();
  }
  const expected: BackpressureWarning = {category: 'invalid-payload', uid};
  expect(warnings).toEqual(invalidValues.flatMap(() => [expected, expected]));
});

test('invalid session labels are absent from rejected restore diagnostics', () => {
  const warnings: BackpressureWarning[] = [];
  const diagnostics = {recordRejectedIpc: (warning: BackpressureWarning) => warnings.push(warning)};
  expect(parseOutputRestoreRequest({uid: 'secret-label', token: 1}, diagnostics)).toBeUndefined();
  expect(warnings).toEqual([{category: 'invalid-payload'}]);
  const serialized = JSON.stringify(warnings);
  expect(serialized).not.toContain('secret');
});

test('framing counts UTF-8 bytes after the UID without modifying data', () => {
  const data = `${uid}é😀\uD800\x1B[2D`;
  expect(sessionOutputByteLength({uid, data})).toBe(13);
  expect(data).toBe(`${uid}é😀\uD800\x1B[2D`);
  expect(sessionOutputByteLength({uid, data: uid})).toBeUndefined();
  expect(sessionOutputByteLength({uid, data: undefined})).toBeUndefined();
  expect(sessionOutputByteLength({uid, data: 'different-prefix'})).toBeUndefined();
});
