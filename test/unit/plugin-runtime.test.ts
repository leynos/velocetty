/** @file Exercise Windows plugin runtime selection with an isolated filesystem port. */
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {expect, test} from 'bun:test';
import {resolvePluginRuntime} from '../../app/config/plugin-runtime';

const bundled = 'C:/Program Files/Velocetty/bin/bun.exe';
const override = 'D:/Tools/bun.exe';
test('Windows probes only explicitly selected or packaged absolute executables', () => {
  for (const candidate of [undefined, 'bun.exe', './bun.exe', 'D:bun.exe', '/apps/bun.exe', 'C:/Tools/bun.cmd']) {
    const probes: string[] = [];
    const selected = resolvePluginRuntime({
      platform: 'win32',
      override: candidate,
      bundled,
      available: (file) => {
        probes.push(file);
        return false;
      }
    });
    expect(selected).toBeUndefined();
    expect(probes).toEqual([bundled]);
  }
});
test('Windows retries the packaged executable after a missing override', () => {
  for (const file of [override, bundled]) {
    expect(resolvePluginRuntime({platform: 'win32', override, bundled, available: (path) => path === file})).toBe(file);
  }
  expect(resolvePluginRuntime({platform: 'win32', override, bundled, available: () => true})).toBe(override);
});
test('POSIX development installs retain PATH lookup', () => {
  expect(
    resolvePluginRuntime({platform: 'linux', override: undefined, bundled: '/bin/bun', available: () => false})
  ).toBe('bun');
});

test('only available drive-qualified executables can reach the Windows installer', () => {
  const name = fc.stringMatching(/^[a-zA-Z0-9_-]{1,25}$/);
  fc.assert(
    fc.property(name, fc.boolean(), fc.boolean(), (stem, availableOverride, availableBundle) => {
      const valid = 'D:/My Tools/' + stem + '.EXE';
      for (const candidate of [valid, stem + '.exe', 'D:' + stem + '.exe', '/' + stem + '.exe', valid + '.cmd']) {
        const probes: string[] = [];
        const chosen = resolvePluginRuntime({
          platform: 'win32',
          override: candidate,
          bundled,
          available(file) {
            probes.push(file);
            return file === bundled ? availableBundle : availableOverride;
          }
        });
        const useOverride = candidate === valid && availableOverride;
        const fallback = availableBundle ? bundled : undefined;
        expect(chosen).toBe(useOverride ? valid : fallback);
        const expected = candidate === valid ? [valid] : [];
        if (!useOverride) expected.push(bundled);
        expect(probes).toEqual(expected);
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
