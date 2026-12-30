/** @file Decide whether the destination session should attempt an executable open. */
type FileFacts = Readonly<{directory: boolean; regular: boolean; executeBit: boolean}>;

/** Example: a POSIX regular file needs an execute bit; Windows inserts its path. */
export function openFileKind(facts: FileFacts, platform: string) {
  if (facts.directory) return 'directory';
  // ConPTY cannot verify the foreground shell, so it must never auto-submit a file.
  return facts.regular && platform !== 'win32' && facts.executeBit ? 'executable-file' : 'regular-file';
}
