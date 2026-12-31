/** @file Resolve a session's restricted OSC 52 mode through injected lookups.
 * createSessionOsc52ModeHandler invokes resolveSessionOsc52Mode with the
 * SessionOsc52ModePort supplied by app/clipboard.ts.
 */
import type {Osc52Mode} from '@shared/types/clipboard';
import {isString} from './runtime-guards';

type SessionWithProfile = Readonly<{profile?: unknown}>;

/** The mode lookup's only external operations. */
export type SessionOsc52ModePort<Sender, Window> = Readonly<{
  decoratedOsc52Value: (profileName: string) => Osc52Mode | undefined;
  profileNames: () => readonly string[];
  sessionForWindow: (window: Window, uid: string) => SessionWithProfile | undefined;
  windowForSender: (sender: Sender) => Window | null;
}>;

/** Fixed failure categories that never carry session or profile data. */
export type SessionOsc52ModeFailure =
  | 'window-unresolved'
  | 'session-unresolved'
  | 'profile-missing'
  | 'plugin-config-failed';

/** A mode lookup result with an optional safe error class. */
export type SessionOsc52ModeResult =
  | Readonly<{ok: true; value: Osc52Mode}>
  | Readonly<{errorClassName?: string; ok: false; reason: SessionOsc52ModeFailure}>;

/** Reports one fixed category and, when available, a sanitized error class. */
export type SessionOsc52ModeReporter = (reason: SessionOsc52ModeFailure, errorClassName?: string) => void;

const success = (value: Osc52Mode): SessionOsc52ModeResult => ({ok: true, value});

/** Example: a plug-in-defined Error subclass is reported only as Error. */
export function errorClassName(error: unknown): string {
  // Plug-ins can choose class names as well as messages. Emit only fixed labels.
  if (error instanceof TypeError) return 'TypeError';
  if (error instanceof RangeError) return 'RangeError';
  return error instanceof Error ? 'Error' : 'UnknownError';
}

function failed(reason: SessionOsc52ModeFailure, error?: unknown): SessionOsc52ModeResult {
  return error === undefined ? {ok: false, reason} : {ok: false, reason, errorClassName: errorClassName(error)};
}

function nonempty(value: unknown): value is string {
  return isString(value) && value.length > 0;
}

function isOsc52Mode(value: unknown): value is Osc52Mode {
  return value === 'off' || value === 'write' || value === 'ask';
}

/**
 * Resolves the session mode without reading Electron or application globals.
 *
 * @example
 * ```ts
 * resolveSessionOsc52Mode(sender, 'session-1', fakePort);
 * // {ok: true, value: 'off'} when the decorated profile uses the default
 * ```
 */
export function resolveSessionOsc52Mode<Sender, Window>(
  sender: Sender,
  uid: unknown,
  port: SessionOsc52ModePort<Sender, Window>
): SessionOsc52ModeResult {
  let window: Window | null;
  try {
    window = port.windowForSender(sender);
  } catch (error) {
    return failed('window-unresolved', error);
  }
  if (window === null) return failed('window-unresolved');
  if (!nonempty(uid)) return failed('session-unresolved');

  let session: SessionWithProfile | undefined;
  try {
    session = port.sessionForWindow(window, uid);
  } catch (error) {
    return failed('session-unresolved', error);
  }
  if (!nonempty(session?.profile)) return failed('session-unresolved');

  return profileMode(session.profile, port);
}

function profileMode<Sender, Window>(
  profile: string,
  port: SessionOsc52ModePort<Sender, Window>
): SessionOsc52ModeResult {
  try {
    if (!port.profileNames().includes(profile)) return failed('profile-missing');
    const mode = port.decoratedOsc52Value(profile);
    return isOsc52Mode(mode) ? success(mode) : failed('plugin-config-failed');
  } catch (error) {
    return failed('plugin-config-failed', error);
  }
}

/** Maps every unresolved lookup to `off` and reports its fixed category. */
export function createSessionOsc52ModeHandler<Sender, Window>(
  port: SessionOsc52ModePort<Sender, Window>,
  report: SessionOsc52ModeReporter
): (sender: Sender, uid: unknown) => Osc52Mode {
  return (sender, uid) => {
    const result = resolveSessionOsc52Mode(sender, uid, port);
    if (result.ok) return result.value;
    try {
      report(result.reason, result.errorClassName);
    } catch {
      // A diagnostic sink cannot turn a fail-closed mode lookup into an IPC error.
    }
    return 'off';
  };
}
