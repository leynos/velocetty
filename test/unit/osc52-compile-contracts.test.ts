/**
 * @file Pin the profile OSC 52 configuration to the runtime policy mode.
 * The TypeScript gate checks the positive and negative assignments below.
 */
import {expectTypeOf, test} from 'bun:test';

import type {IpcCommands, SessionId} from '@shared/types/common';
import type {Osc52Mode} from '@shared/types/clipboard';
import type {configOptions} from '@shared/types/config';
import type {ClipboardMode, ClipboardPolicyOutcome} from '../../lib/utils/osc52';

type ProfileConfig = configOptions['profiles'][number]['config'];
type ProfileOsc52Mode = NonNullable<ProfileConfig['osc52']>;

// @ts-expect-error Unknown OSC 52 permissions must not reach the clipboard policy.
const invalidMode: ProfileOsc52Mode = 'always';

test('profile, policy, and clipboard IPC mode contracts stay aligned', () => {
  expectTypeOf<ProfileOsc52Mode>().toEqualTypeOf<ClipboardMode>();
  expectTypeOf<IpcCommands['clipboard.getSessionOsc52Mode']>().toEqualTypeOf<(uid: SessionId) => Osc52Mode>();
  void invalidMode;
});

test('wire protocol errors cannot be returned by clipboard policy', () => {
  expectTypeOf<Extract<'unsupported-selector', ClipboardPolicyOutcome>>().toBeNever();
});
