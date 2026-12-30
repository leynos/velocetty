/** @file Cover the validation outcomes for renderer session options. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import type {sessionExtraOptions} from '@shared/types/common';
import {InvalidSessionExtraOptionsError, parseSessionExtraOptions} from '../../app/ui/session-options';

// SAFETY: The parser validates this test-only untrusted value before returning options.
const parseUntrusted = (payload: unknown) => parseSessionExtraOptions(payload as sessionExtraOptions);

test('rejects unsupported keys with a bounded option name', () => {
  expect(() => parseUntrusted({unexpected: 'private'})).toThrow(
    new InvalidSessionExtraOptionsError('Session option "unexpected" is not supported.')
  );
});

for (const [field, value] of [
  ['shell', 'bash'],
  ['shellArgs', ['--login']]
] as const) {
  test(`rejects the removed ${field} process override`, () => {
    expect(() => parseUntrusted({[field]: value})).toThrow(
      new InvalidSessionExtraOptionsError(`Session option "${field}" is not supported.`)
    );
  });
}

test('reports the first invalid option without returning the payload', () => {
  expect(() => parseUntrusted({rows: 'twenty', shell: 'bash'})).toThrow('Session option "rows" is invalid:');
});

test('rejects a non-object session payload', () => {
  expect(() => parseUntrusted(null)).toThrow(
    new InvalidSessionExtraOptionsError('Session options payload must be an object.')
  );
});

const optionFields = {
  requestId: fc.uuid({version: 4}),
  cwd: fc.string(),
  splitDirection: fc.constantFrom('HORIZONTAL', 'VERTICAL'),
  activeUid: fc.oneof(fc.string(), fc.constant(null)),
  isNewGroup: fc.boolean(),
  rows: fc.integer(),
  cols: fc.integer(),
  profile: fc.string()
};
const validOptions = fc.record(optionFields, {requiredKeys: []});
const allowedKeys = new Set(Object.keys(optionFields));
const runs = {numRuns: fastCheckRunCount()};

test('valid renderer options preserve the supplied fields and values', () => {
  fc.assert(
    fc.property(validOptions, (options) => {
      expect(options).toEqual(parseUntrusted(options));
    }),
    runs
  );
});

test('adding an unsupported field to valid options rejects the entire request', () => {
  const unsupported = fc.string().filter((key) => !allowedKeys.has(key));
  fc.assert(
    fc.property(validOptions, unsupported, fc.jsonValue(), (options, key, value) => {
      const parse = () => parseUntrusted({...options, [key]: value});
      expect(parse).toThrow(InvalidSessionExtraOptionsError);
      expect(parse).toThrow('is not supported');
    }),
    runs
  );
});

test('successful parses expose only session option keys', () => {
  const payloads = fc.oneof(validOptions, fc.dictionary(fc.string(), fc.jsonValue()));
  fc.assert(
    fc.property(payloads, (payload) => {
      let parsed: sessionExtraOptions;
      try {
        parsed = parseUntrusted(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(InvalidSessionExtraOptionsError);
        return;
      }
      expect(Object.keys(parsed).every((key) => allowedKeys.has(key))).toBe(true);
    }),
    runs
  );
});

test('keeps profile and active session identifiers when splitting a pane', () => {
  const options = {profile: 'local', activeUid: 'pane-1', splitDirection: 'VERTICAL', rows: 24};
  expect(parseUntrusted(options)).toMatchObject(options);
  expect(parseSessionExtraOptions()).toEqual({});
});
