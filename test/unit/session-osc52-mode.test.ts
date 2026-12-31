/** @file Exercise the injectable session mode resolver without Electron.
 * Supply fake lookups to resolveSessionOsc52Mode in session-osc52-mode.ts.
 */
import {expect, test} from 'bun:test';
import {createSessionOsc52ModeHandler, resolveSessionOsc52Mode} from '../../app/utils/session-osc52-mode';

type WindowFixture = Readonly<{id: string}>;

function port(overrides: Partial<Parameters<typeof resolveSessionOsc52Mode<string, WindowFixture>>[2]> = {}) {
  return {
    windowForSender: (_sender: string) => ({id: 'window'}),
    sessionForWindow: (_window: WindowFixture, _uid: string) => ({profile: 'trusted'}),
    profileNames: () => ['trusted'],
    decoratedOsc52Value: (_profile: string) => 'write' as const,
    ...overrides
  };
}

test('resolves the decorated mode using only the supplied lookup port', () => {
  expect(resolveSessionOsc52Mode('sender', 'session', port())).toEqual({ok: true, value: 'write'});
});

test('returns fixed failure reasons for unresolved windows, sessions, and profiles', () => {
  const sessions = new Map<string, {profile: string}>();
  expect(resolveSessionOsc52Mode('sender', 'session', port({windowForSender: () => null}))).toEqual({
    ok: false,
    reason: 'window-unresolved'
  });
  expect(
    resolveSessionOsc52Mode('sender', 'session', port({sessionForWindow: (_window, uid) => sessions.get(uid)}))
  ).toEqual({
    ok: false,
    reason: 'session-unresolved'
  });
  expect(resolveSessionOsc52Mode('sender', 'session', port({profileNames: () => []}))).toEqual({
    ok: false,
    reason: 'profile-missing'
  });
});

test('classifies plug-in configuration failures without retaining exception messages', () => {
  const result = resolveSessionOsc52Mode(
    'sender',
    'session',
    port({
      decoratedOsc52Value: () => {
        class PrivateProfileName extends Error {}
        throw new PrivateProfileName('private detail');
      }
    })
  );
  expect(result).toEqual({ok: false, reason: 'plugin-config-failed', errorClassName: 'Error'});
});

test('keeps the mode off if its diagnostic reporter fails', () => {
  const handler = createSessionOsc52ModeHandler(port({windowForSender: () => null}), () => {
    throw new Error('diagnostic sink failed');
  });
  expect(handler('sender', 'session')).toBe('off');
});
