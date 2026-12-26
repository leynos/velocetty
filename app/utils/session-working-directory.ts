/** @file Preserves launch and active-session directory selection independently of host access. */
export type DirectoryPaths = Readonly<{
  sep: string;
  normalize(path: string): string;
  isAbsolute(path: string): boolean;
}>;
export type LaunchDirectory = Readonly<{
  argument?: string | undefined;
  platform: string;
  configuredDirectory?: string | undefined;
  homeDirectory: string;
}>;
export type PreservedDirectory = Readonly<{
  preserveCWD?: boolean | undefined;
  active?: {profile: string; pty?: {pid: number} | null} | undefined;
  profile: string;
}>;
export type PreservedDirectoryPorts = Readonly<{
  isAbsolute(path: string): boolean;
  exists(path: string): boolean;
  read(pid: number): string | null;
  reportReadError(error: unknown): void;
}>;

/** Keeps the absolute launch argument ahead of profile and home defaults.
 * Example: launchWorkingDirectory({argument: '/work', platform: 'linux', homeDirectory: '/home'}, paths) returns '/work'.
 */
export function launchWorkingDirectory(input: LaunchDirectory, paths: DirectoryPaths): string {
  let argPath = input.argument;
  if (argPath && input.platform === 'win32') {
    if (/[a-zA-Z]:"/.test(argPath)) argPath = argPath.replace('"', paths.sep);
    argPath = paths.normalize(argPath + paths.sep);
  }
  if (argPath && paths.isAbsolute(argPath)) return argPath;
  if (input.configuredDirectory && paths.isAbsolute(input.configuredDirectory)) return input.configuredDirectory;
  return input.homeDirectory;
}

/** Preserves only a matching active session's existing absolute directory.
 * Returns an empty string on missing/invalid directories or native-read failure,
 * letting the caller use its launch/profile/home fallback. Read failures are reported once.
 * Example: preservedWorkingDirectory({active, profile: 'default'}, ports) returns '/work' or ''.
 */
export function preservedWorkingDirectory(input: PreservedDirectory, ports: PreservedDirectoryPorts): string {
  if (input.preserveCWD === false) return '';
  if (!input.active || input.active.profile !== input.profile) return '';
  const pid = input.active.pty?.pid;
  if (pid === undefined) return '';
  return existingWorkingDirectory(pid, ports);
}
function existingWorkingDirectory(pid: number, ports: PreservedDirectoryPorts): string {
  let cwd = '';
  try {
    cwd = ports.read(pid) || '';
  } catch (error) {
    ports.reportReadError(error);
  }
  if (!cwd || !ports.isAbsolute(cwd)) return '';
  return ports.exists(cwd) ? cwd : '';
}
