/** @file Output IPC validation and UID-prefix byte framing at the transport edge. */
import {expect, spyOn, test} from 'bun:test';
import {
  parseOutputAcknowledgement,
  parseOutputRestoreRequest,
  sessionOutputByteLength
} from '../../../app/session-output-protocol';
import {asSessionId} from '../../../app/utils/shared-ids';

const uid = asSessionId('33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2');

test('pure parsers return typed payloads without mutating input or logging', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const input = Object.freeze({uid, bytes: 12, content: 'excluded'});
  try {
    expect(parseOutputAcknowledgement(input)).toEqual({kind: 'accepted', payload: {uid, bytes: 12}});
    expect(parseOutputRestoreRequest(Object.freeze({uid, token: 0, content: 'excluded'}))).toEqual({
      kind: 'accepted',
      payload: {uid, token: 0}
    });
    expect(parseOutputAcknowledgement(Object.freeze({uid, bytes: -1}))).toEqual({
      kind: 'rejected',
      warning: {category: 'invalid-payload', uid}
    });
    expect(input).toEqual({uid, bytes: 12, content: 'excluded'});
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

test('rejections contain only the closed category and validated UID', () => {
  const invalidValues = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 'secret-offset'];
  for (const invalid of invalidValues) {
    expect(parseOutputAcknowledgement({uid, bytes: invalid, content: 'secret-content'})).toEqual({
      kind: 'rejected',
      warning: {category: 'invalid-payload', uid}
    });
    expect(parseOutputRestoreRequest({uid, token: invalid})).toEqual({
      kind: 'rejected',
      warning: {category: 'invalid-payload', uid}
    });
  }
});

test('invalid session labels are absent from returned warnings', () => {
  const result = parseOutputRestoreRequest({uid: 'secret-label', token: 1});
  expect(result).toEqual({kind: 'rejected', warning: {category: 'invalid-payload'}});
  expect(JSON.stringify(result)).not.toContain('secret');
});

test('framing counts UTF-8 bytes after the UID without modifying data', () => {
  const data = `${uid}é😀\uD800\x1B[2D`;
  expect(sessionOutputByteLength({uid, data})).toBe(13);
  expect(data).toBe(`${uid}é😀\uD800\x1B[2D`);
  expect(sessionOutputByteLength({uid, data: uid})).toBeUndefined();
  expect(sessionOutputByteLength({uid, data: undefined})).toBeUndefined();
  expect(sessionOutputByteLength({uid, data: 'different-prefix'})).toBeUndefined();
});
