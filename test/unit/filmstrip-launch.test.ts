/** @file Check the synchronized probe's command-line argument boundary. */
import {expect, test} from 'bun:test';
import {parseProbeArguments} from '../replay/launch';

test('parses the required fields for one packaged pass', () => {
  expect(parseProbeArguments(['out', 'packaged', '/usr/bin/app', 'dom', '6.0'])).toEqual({
    destination: 'out',
    entry: 'packaged',
    binary: '/usr/bin/app',
    renderer: 'dom',
    revision: '6.0',
    rounds: 1
  });
});

test('parses the development entry and stress option', () => {
  expect(parseProbeArguments(['out', 'dist/app/e2e-entry.mjs', 'electron', 'webgl', '5.5', '--stress'])).toEqual({
    destination: 'out',
    entry: 'dist/app/e2e-entry.mjs',
    binary: 'electron',
    renderer: 'webgl',
    revision: '5.5',
    rounds: 10
  });
});

test('rejects missing fields, unsupported revisions and unexpected options', () => {
  expect(() => parseProbeArguments(['out', 'packaged'])).toThrow('Expected destination');
  expect(() => parseProbeArguments(['out', 'packaged', 'app', 'webgl'])).toThrow('Missing revision');
  expect(() => parseProbeArguments(['out', 'packaged', 'app', 'webgl', '6.1'])).toThrow('Unsupported revision');
  expect(() => parseProbeArguments(['out', 'packaged', 'app', 'gpu', '6.0'])).toThrow('Specify a renderer');
  expect(() => parseProbeArguments(['out', 'packaged', 'app', 'dom', '6.0', '--unknown'])).toThrow(
    'Unexpected probe option'
  );
});
