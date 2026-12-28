/** @file Resolve a clipboard snapshot against the live destination of a paste. */
import {lookupForeground, type DropSession, type ForegroundPorts} from './foreground-shell';
import {quoteShellLiteral, type Report, type ShellTarget} from './shell-quoting';
import type {ClipboardSnapshot} from './clipboard-paths';

type Reason =
  | Parameters<Report>[0]
  | 'missing-window'
  | 'invalid-uid'
  | 'missing-session'
  | 'destroyed-window'
  | 'changed-session'
  | 'invalid-list'
  | 'read-failed';
export type ClipboardReport = (reason: Reason, shell: string) => void;
type PastePorts = ForegroundPorts & {
  read: () => Promise<ClipboardSnapshot>;
  sessionFor: (uid: string) => DropSession | undefined;
  isLive: () => boolean;
  report: ClipboardReport;
};
type PasteResult =
  | {kind: 'paths'; text: string}
  | {kind: 'no-file-list'; text: string | null}
  | {kind: 'refused'; reason: Reason};

/** Example: quoteShellPaths(['a b', 'c'], 'pwsh') returns "'a b' 'c'". */
export function quoteShellPaths(paths: readonly string[], shell: ShellTarget, report: Report = () => {}): string {
  const args: string[] = [];
  for (const path of paths) {
    if (/[\p{Zl}\p{Zp}]/u.test(path)) {
      report('control-character', 'unknown');
      return '';
    }
    const literal = quoteShellLiteral(path, shell, report);
    if (!literal) return '';
    args.push(literal);
  }
  return args.join(' ');
}

/** Example: a renamed or replaced pane cannot receive a paste started by its predecessor. */
export async function resolveFileArguments(ports: PastePorts, uid: string): Promise<PasteResult> {
  const refuse = (reason: Reason, shell = 'unknown'): PasteResult => {
    ports.report(reason, shell);
    return {kind: 'refused', reason};
  };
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
  if (snapshot.kind === 'invalid-list') return refuse('invalid-list');
  if (snapshot.kind === 'no-file-list') return snapshot;

  const target = lookupForeground(session, ports);
  if (!target.ok) return refuse(target.reason);
  let refusal: PasteResult = {kind: 'refused', reason: 'invalid-list'};
  const text = quoteShellPaths(snapshot.paths, target.shell, (reason, shell) => {
    refusal = refuse(reason, shell);
  });
  return text ? {kind: 'paths', text} : refusal;
}
