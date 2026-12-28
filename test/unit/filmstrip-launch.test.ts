/**
 * @file Check argument parsing and revision identity at the probe boundary.
 * These unit tests protect launch.ts from silently accepting malformed flags
 * or confusing a requested xterm generation with the loaded runtime.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {artifactPathFor, parseProbeArguments, requireMatchingRevision} from '../replay/launch';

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
  expect(() => parseProbeArguments(['out', 'packaged', 'app', 'dom', '6.0', '--stress', '--unknown'])).toThrow(
    'Unexpected probe option'
  );
  expect(() => parseProbeArguments(['out', 'packaged', 'app', 'dom', '6.0', '--unknown'])).toThrow(
    'Unexpected probe option'
  );
});

test('identifies the xterm generation from runtime capabilities and rejects a wrong label', () => {
  expect(requireMatchingRevision('5.3', {hasInput: false, hasSynchronizedOutputMode: false})).toBe('5.3');
  expect(requireMatchingRevision('5.5', {hasInput: true, hasSynchronizedOutputMode: false})).toBe('5.5');
  expect(requireMatchingRevision('6.0', {hasInput: false, hasSynchronizedOutputMode: true})).toBe('6.0');
  expect(requireMatchingRevision('6.0', {hasInput: true, hasSynchronizedOutputMode: true})).toBe('6.0');
  expect(() => requireMatchingRevision('5.3', {hasInput: true, hasSynchronizedOutputMode: true})).toThrow(
    'labelled 5.3, running 6.0'
  );
});

test('selects the exact artifact loaded by packaged and development launches', () => {
  expect(artifactPathFor('packaged', '/opt/velocetty/resources/app.asar')).toBe('/opt/velocetty/resources/app.asar');
  expect(artifactPathFor('dist/app/e2e-entry.mjs', '/work/dist/app')).toBe(
    path.resolve('/work/dist/app/renderer/bundle.js')
  );
  expect(() => artifactPathFor('packaged', '/opt/velocetty/resources/app')).toThrow('Expected packaged app.asar');
});
