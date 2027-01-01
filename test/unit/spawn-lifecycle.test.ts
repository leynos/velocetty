/** @file Keep probe sandbox settings aligned with the development launch on every supported platform. */
import {expect, test} from 'bun:test';
import {sandboxArgs} from '../e2e/spawn-lifecycle';

test('only Linux CI or an explicit Linux sandbox opt-out adds sandbox flags', () => {
  const flags = ['--no-sandbox', '--disable-setuid-sandbox'];
  for (const platform of ['linux', 'darwin', 'win32'] as const) {
    const expected = platform === 'linux' ? flags : [];
    expect(sandboxArgs(platform, {CI: 'true'})).toEqual(expected);
    expect(sandboxArgs(platform, {ELECTRON_DISABLE_SANDBOX: '1'})).toEqual(expected);
    expect(sandboxArgs(platform, {CI: 'false', ELECTRON_DISABLE_SANDBOX: '0'})).toEqual([]);
    expect(sandboxArgs(platform, {})).toEqual([]);
  }
});
