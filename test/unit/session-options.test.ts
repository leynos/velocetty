/** @file Cover the validation outcomes for renderer session options. */
import {expect, test} from 'bun:test';
import type {sessionExtraOptions} from '@shared/types/common';
import {InvalidSessionExtraOptionsError, parseSessionExtraOptions} from '../../app/ui/session-options';

// SAFETY: The parser validates this test-only untrusted value before returning options.
const parseUntrusted = (payload: unknown) => parseSessionExtraOptions(payload as sessionExtraOptions);

test('rejects unsupported keys with a bounded option name', () => {
  expect(() => parseUntrusted({unexpected: 'private'})).toThrow(
    new InvalidSessionExtraOptionsError('Session option "unexpected" is not supported.')
  );
});

test('reports the first invalid option without returning the payload', () => {
  expect(() => parseUntrusted({rows: 'twenty', shell: 'bash'})).toThrow('Session option "rows" is invalid:');
});

test('rejects a non-object session payload', () => {
  expect(() => parseUntrusted(null)).toThrow(
    new InvalidSessionExtraOptionsError('Session options payload must be an object.')
  );
});
