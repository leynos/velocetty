/** @file Check the Windows PTY reducer without a preload or OS probe. */
import {expect, test} from 'bun:test';
import {windowsPtyConfig} from '../../lib/reducers/windows-pty';
import reducer from '../../lib/reducers/ui';
import defaults from '../../app/config/config-default.json';
import {CONFIG_LOAD, CONFIG_RELOAD} from '@shared/constants/config';

test('the build threshold and explicit profile override select the PTY backend', () => {
  expect(windowsPtyConfig(undefined, 18_308).windowsPty?.backend).toBe('winpty');
  expect(windowsPtyConfig(undefined, 18_309).windowsPty?.backend).toBe('conpty');
  expect(windowsPtyConfig(false, 22_000).windowsPty?.backend).toBe('winpty');
  expect(windowsPtyConfig(true, 17_000).windowsPty?.backend).toBe('conpty');
  expect(windowsPtyConfig(null)).toEqual({});
  expect(windowsPtyConfig(true, Number.NaN)).toEqual({});
});

test('load and reload actions carry Windows build metadata through the UI reducer', () => {
  const loaded = reducer(undefined, {
    type: CONFIG_LOAD,
    config: {...defaults.config, quickEdit: undefined},
    windowsBuild: 18_308
  });
  expect(loaded.windowsPty?.backend).toBe('winpty');
  expect(loaded.windowsPty?.buildNumber).toBe(18_308);
  expect(loaded.quickEdit).toBe(true);

  const reloaded = reducer(loaded, {
    type: CONFIG_RELOAD,
    config: {...defaults.config, useConpty: true, quickEdit: false},
    windowsBuild: 17_000,
    now: 1
  });
  expect(reloaded.windowsPty?.backend).toBe('conpty');
  expect(reloaded.windowsPty?.buildNumber).toBe(17_000);
  expect(reloaded.quickEdit).toBe(false);
});
