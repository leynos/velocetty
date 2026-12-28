/** @file Verify package labels from staged ELF headers independently of the build host. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {packageArchitecture} from '../../bin/package-linux';

test('package architecture follows the ELF machine field', () => {
  const header = new Uint8Array(20);
  header.set([127, 69, 76, 70, 2, 1]);
  for (const [machine, arch] of [
    [62, 'amd64'],
    [183, 'arm64']
  ] as const) {
    header[18] = machine;
    expect(packageArchitecture(header)).toBe(arch);
  }
  header[18] = 3;
  expect(() => packageArchitecture(header)).toThrow();
  header[0] = 0;
  expect(() => packageArchitecture(header)).toThrow();
});

const prefix = [127, 69, 76, 70, 2, 1];

test('declines truncated, 32-bit and big-endian ELF headers', () => {
  const header = new Uint8Array(20);
  header.set(prefix);
  header[18] = 62;
  expect(() => packageArchitecture(header.subarray(0, 19))).toThrow('ELF64');
  header[4] = 1;
  expect(() => packageArchitecture(header)).toThrow('ELF64');
  header[4] = 2;
  header[5] = 2;
  expect(() => packageArchitecture(header)).toThrow('ELF64');
});

test('accepts precisely the supported machine and ELF prefix combinations', () => {
  const magic = fc.oneof(fc.constant(prefix), fc.uint8Array({minLength: 6, maxLength: 6}));
  const machine = fc.oneof(fc.constantFrom(62, 183), fc.integer({min: 0, max: 65_535}));
  const bytes = fc.uint8Array({minLength: 24, maxLength: 24});
  fc.assert(
    fc.property(bytes, magic, machine, (data, start, code) => {
      const header = data.subarray(2, 22);
      header.set(start);
      header[18] = code & 255;
      header[19] = code >>> 8;
      if (prefix.every((byte, i) => start[i] === byte) && [62, 183].includes(code)) {
        expect(packageArchitecture(header)).toBe(code === 62 ? 'amd64' : 'arm64');
      } else {
        expect(() => packageArchitecture(header)).toThrow();
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
