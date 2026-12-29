/** @file Pin the bounded reader and refusal types under bun check:types. */
import {expect, test} from 'bun:test';
import type {SettingsWriteFailure} from '@shared/settings/protocol';
import type {BoundedUtf8Read} from '../../app/config/bounded-utf8-reader';
import type {ConfigWriteFailureReason} from '../../app/config/config-write-types';
import type {KeybindingsFileSystem} from '../../app/config/keybindings-store-contract';
import type {KeybindingsWriteWarning} from '../../app/config/keybindings-store-reporting';
import {settingsFailureOf} from '../../app/settings/settings-projection';

function checkContracts(
  files: KeybindingsFileSystem,
  read: BoundedUtf8Read,
  partial: Record<Exclude<ConfigWriteFailureReason, 'source-too-large'>, SettingsWriteFailure>
) {
  // @ts-expect-error The keybindings file port cannot bypass bounded reads.
  void files.readFileSync;
  if (read.kind === 'too-large') {
    // @ts-expect-error An oversized result never exposes partial text.
    void read.text;
  }
  // @ts-expect-error A complete mapping cannot omit the size refusal.
  const incomplete: Record<ConfigWriteFailureReason, SettingsWriteFailure> = partial;
  return incomplete;
}

test('oversized writes keep their reason through Settings and keybinding warnings', () => {
  void checkContracts;
  const reason: ConfigWriteFailureReason = 'source-too-large';
  const warning: KeybindingsWriteWarning = {kind: reason};
  const projected: SettingsWriteFailure = settingsFailureOf(reason);
  expect(projected).toBe(warning.kind);
});
