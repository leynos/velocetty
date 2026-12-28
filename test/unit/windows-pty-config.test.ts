/** @file Check the Windows PTY reducer without a preload or OS probe. */
import {expect, test} from 'bun:test';
import {windowsPtyConfig} from '../../lib/reducers/windows-pty';

test('the build threshold and explicit profile override select the PTY backend', () => {
  expect(windowsPtyConfig(undefined, 18_308).windowsPty?.backend).toBe('winpty');
  expect(windowsPtyConfig(undefined, 18_309).windowsPty?.backend).toBe('conpty');
  expect(windowsPtyConfig(false, 22_000).windowsPty?.backend).toBe('winpty');
  expect(windowsPtyConfig(true, 17_000).windowsPty?.backend).toBe('conpty');
  expect(windowsPtyConfig(null)).toEqual({});
  expect(windowsPtyConfig(true, Number.NaN)).toEqual({});
});
