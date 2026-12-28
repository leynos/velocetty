/** @file Preserve the clipboard API while session input consumes the typed lookup result directly. */
import {lookupForeground, type DropSession, type ForegroundPorts} from './foreground-shell';
import {linuxForeground} from './linux-foreground';
import type {Report, ShellTarget} from './shell-quoting';

export {quoteShellLiteral, unverifiedConpty, type ShellTarget} from './shell-quoting';

/** Example: foregroundShell(session, 'linux') returns null if the foreground process disappeared. */
export function foregroundShell(
  session: DropSession,
  platform = process.platform,
  report?: Report,
  foregroundExecutable: ForegroundPorts['foregroundExecutable'] = linuxForeground
): ShellTarget | null {
  const result = lookupForeground(session, {platform, foregroundExecutable});
  if (result.ok) return result.shell;
  report?.(result.reason, 'unknown');
  return null;
}
