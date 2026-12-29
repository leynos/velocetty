/**
 * @file Pin the profile OSC 52 configuration to the runtime policy mode.
 * The TypeScript gate checks the positive and negative assignments below.
 */
import {expect, expectTypeOf, test} from 'bun:test';

import type {configOptions} from '@shared/types/config';
import type {ClipboardMode} from '../../lib/utils/osc52';

type ProfileConfig = configOptions['profiles'][number]['config'];
type ProfileOsc52Mode = NonNullable<ProfileConfig['osc52']>;

const supportedModes = ['off', 'write', 'ask'] as const satisfies readonly ProfileOsc52Mode[];

// @ts-expect-error Unknown OSC 52 permissions must not reach the clipboard policy.
const invalidMode: ProfileOsc52Mode = 'always';

test('profile OSC 52 values match the runtime policy type', () => {
  expectTypeOf<ProfileOsc52Mode>().toEqualTypeOf<ClipboardMode>();
  expect(supportedModes).toEqual(['off', 'write', 'ask']);
  expect(String(invalidMode)).toBe('always');
});
