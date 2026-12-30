/**
 * @file Route an open action without exposing directory names to a shell.
 * openPath returns a working directory, an instruction to queue a file for
 * quoting in a new session, or a bounded refusal. The UI adapter supplies the
 * file kind and passes accepted file requests to session-file-transport.ts.
 */
export type FileKind = 'regular-file' | 'executable-file';
type OpenRoute =
  | {ok: true; kind: 'directory'; cwd: string}
  | {ok: true; kind: FileKind; path: string}
  | {ok: false; reason: 'control-character'};

/** Example: openPath('/a b', 'directory') selects cwd /a b without a terminal write. */
export function openPath(path: string, kind: 'directory' | FileKind): OpenRoute {
  if (kind === 'directory') return {ok: true, kind, cwd: path};
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return {ok: false, reason: 'control-character'};
  return {ok: true, kind, path};
}
