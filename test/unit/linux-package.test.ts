/** @file Verify package labels from staged ELF headers independently of the build host. */
import {expect, test} from 'bun:test';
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
