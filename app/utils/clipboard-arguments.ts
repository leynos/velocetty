/**
 * @file Resolve a paste snapshot into shell-quoted arguments for its destination session.
 *
 * The IPC handler in app/clipboard.ts supplies the snapshot reader from
 * clipboard-paths.ts. After the read, recheck the window and session before
 * using foreground-shell.ts to identify the shell and shell-quoting.ts to
 * produce literal arguments or a bounded refusal reason.
 */
import {lookupForeground, type DropSession, type ForegroundPorts} from './foreground-shell';
import {literalResult, type Report, type ShellTarget} from './shell-quoting';
import type {ClipboardSnapshot} from './clipboard-paths';

type Reason =
  | Parameters<Report>[0]
  | 'missing-window'
  | 'invalid-uid'
  | 'missing-session'
  | 'destroyed-window'
  | 'changed-session'
  | 'invalid-list'
  | 'clipboard-changed'
  | 'read-failed';
export type ClipboardReport = (reason: Reason, shell: string) => void;
type PastePorts = ForegroundPorts & {
  read: () => Promise<ClipboardSnapshot>;
  sessionFor: (uid: string) => DropSession | undefined;
  isLive: () => boolean;
};
type Refused = {kind: 'refused'; reason: Reason; shell: string};
type PasteResult = {kind: 'paths' | 'text'; text: string} | {kind: 'none'} | Refused;

function refuse(reason: Reason): Refused {
  return {kind: 'refused', reason, shell: 'unknown'};
}

/** Example: quoteShellPaths(['a b', 'c'], 'pwsh') returns both quoted arguments in order. */
export function quoteShellPaths(paths: readonly string[], shell: ShellTarget): PasteResult {
  if (paths.length === 0) return {kind: 'none'};
  const args: string[] = [];
  for (const path of paths) {
    if (/[\p{Zl}\p{Zp}]/u.test(path)) return refuse('control-character');
    const literal = literalResult(path, shell);
    if (literal.kind === 'refused') return literal;
    args.push(literal.text);
  }
  return {kind: 'paths', text: args.join(' ')};
}

function formatPaste(snapshot: ClipboardSnapshot, session: DropSession, ports: ForegroundPorts): PasteResult {
  switch (snapshot.kind) {
    case 'invalid-list':
    case 'clipboard-changed': {
      return refuse(snapshot.kind);
    }
    case 'no-file-list': {
      return snapshot.text === null ? {kind: 'none'} : {kind: 'text', text: snapshot.text};
    }
    case 'paths': {
      const target = lookupForeground(session, ports);
      return target.ok ? quoteShellPaths(snapshot.paths, target.shell) : refuse(target.reason);
    }
  }
}

/** Example: a replaced pane cannot receive a paste started by its predecessor. */
export async function resolveFileArguments(ports: PastePorts, uid: string): Promise<PasteResult> {
  const session = ports.sessionFor(uid);
  if (!session) return refuse('missing-session');
  let snapshot: ClipboardSnapshot;
  try {
    snapshot = await ports.read();
  } catch {
    return refuse('read-failed');
  }
  if (!ports.isLive()) return refuse('destroyed-window');
  if (ports.sessionFor(uid) !== session) return refuse('changed-session');
  return formatPaste(snapshot, session, ports);
}
