/**
 * @file Route an open action without exposing directory names to a shell.
 * openPath returns a working directory, an instruction to queue a file for
 * quoting in a new session, or a bounded refusal. The UI adapter supplies the
 * file kind and passes accepted file requests to session-file-transport.ts.
 */
import type {OpenPathResult} from '@shared/ipc/bridge';

export type FileKind = 'regular-file' | 'executable-file';
export type OpenRoute =
  | {ok: true; kind: 'directory'; cwd: string}
  | {ok: true; kind: FileKind; path: string}
  | {ok: false; reason: 'control-character'};

/** Example: openPath('/a b', 'directory') selects cwd /a b without a terminal write. */
export function openPath(path: string, kind: 'directory' | FileKind): OpenRoute {
  if (kind === 'directory') return {ok: true, kind, cwd: path};
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return {ok: false, reason: 'control-character'};
  return {ok: true, kind, path};
}

type Request = (path: string) => Promise<OpenPathResult>;
type Refusal = Exclude<OpenPathResult, {kind: 'described'}>;

/** Example: an unpermitted inspection stops before consuming a grant. */
export async function resolveOpenPath(path: string, inspect: Request, consume: Request): Promise<OpenRoute | Refusal> {
  const inspection = await inspect(path);
  if (inspection.kind === 'not-permitted') return inspection;
  // The file may have changed since inspection. Only the consuming call authorizes a launch.
  const opened = await consume(path);
  if (opened.kind !== 'described') return opened;
  if (opened.directory) return openPath(path, 'directory');
  return openPath(path, opened.executable ? 'executable-file' : 'regular-file');
}
