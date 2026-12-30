/**
 * @file Check four-pane runner input validation without launching Electron.
 * The parsed object is the configuration passed to the driver and soak path.
 */
import {expect, test} from 'bun:test';
import {parseRunConfig} from '../replay/four-pane/configuration';

test('parses a bounded run and the reviewed workload directory once', () => {
  expect(parseRunConfig(['app', 'evidence', 'swiftshader', '60'], {BAUD_DIR: '/reviewed/workloads'})).toEqual({
    binary: 'app',
    folder: 'evidence',
    backend: 'swiftshader',
    seconds: 60,
    baudDir: '/reviewed/workloads'
  });
});

test('rejects malformed duration and missing workload paths before a soak', () => {
  expect(() => parseRunConfig(['app', 'evidence', 'gpu-off', '1.5'], {BAUD_DIR: 'scripts'})).toThrow('0–1800 seconds');
  expect(() => parseRunConfig(['app', 'evidence', 'gpu-off', '1801'], {})).toThrow('0–1800 seconds');
  expect(() => parseRunConfig(['app', 'evidence', 'gpu-off', '1'], {})).toThrow('Set BAUD_DIR');
  expect(parseRunConfig(['app', 'evidence', 'gpu-off'], {}).seconds).toBe(0);
});
