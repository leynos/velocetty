/**
 * @file Exercise the Chafa player guards without starting a subprocess.
 * Use a real trace to distinguish corrupt data from incorrect digest handling.
 */
import {expect, test} from 'bun:test';
import {verifyTrace} from '../../replay/graphics/chafa-integrity';
import {parsePlayerOptions} from '../../replay/graphics/chafa-options';
import manifest from '../../replay/graphics/fixtures/chafa/manifest.json';

test('the Chafa player accepts its defaults and minimum period', () => {
  expect(parsePlayerOptions(['chafa'])).toEqual({durationSeconds: 0, periodMs: 700});
  expect(parsePlayerOptions(['chafa', '--period-ms=50', '--duration=1'])).toEqual({durationSeconds: 1, periodMs: 50});
});

test('the player rejects absent and unknown workloads', () => {
  expect(() => parsePlayerOptions([])).toThrow('Available workload');
  expect(() => parsePlayerOptions(['invalid'])).toThrow('Available workload');
});

for (const value of ['', '  ', '-1', 'NaN', 'Infinity']) {
  test(`reject a duration of ${value}`, () => {
    expect(() => parsePlayerOptions(['chafa', `--duration=${value}`])).toThrow('Invalid duration');
  });
}

for (const value of ['49', 'NaN', 'Infinity']) {
  test(`reject a period of ${value}`, () => {
    expect(() => parsePlayerOptions(['chafa', `--period-ms=${value}`])).toThrow('Invalid period');
  });
}

test('a modified trace fails verification against the reviewed manifest', async () => {
  const trace = manifest.frames[0].traces[0];
  const bytes = await Bun.file(new URL(`../../replay/graphics/fixtures/chafa/${trace.path}`, import.meta.url)).bytes();
  verifyTrace(bytes, trace);
  expect(() => verifyTrace(bytes.subarray(1), trace)).toThrow('Trace digest mismatch');
});
