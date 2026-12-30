/** @file Builds shell environments using explicit, synchronous host ports. */
export type SessionKind = 'shell' | 'ssh';

export type SessionEnvironmentPorts = {
  sourceEnv: Readonly<NodeJS.ProcessEnv>;
  readShellEnv(shell: string): NodeJS.ProcessEnv;
  readLocale(): string;
  readProfileEnv(profile: string): NodeJS.ProcessEnv | undefined;
  decorateEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  cliDirectory: string;
  defaultShell: string;
  productName: string;
  version: string;
};

const shellForEnvironment = (shell: string, defaultShell: string, kind: SessionKind) =>
  kind === 'ssh' ? defaultShell : shell;

/** Creates a profile-aware PTY environment without mutating its source.
 * Host read and decorator errors propagate unchanged; no partial environment is returned.
 * Example: createSessionEnvironment('default', '/bin/bash', ports).
 */
export const createSessionEnvironment = (
  profile: string,
  shell: string,
  ports: SessionEnvironmentPorts,
  kind: SessionKind = 'shell'
): NodeJS.ProcessEnv => {
  const envFromConfig = ports.readProfileEnv(profile);
  const discoveryShell = shellForEnvironment(shell, ports.defaultShell, kind);
  const cleanEnv =
    ports.sourceEnv.APPIMAGE && ports.sourceEnv.APPDIR ? ports.readShellEnv(discoveryShell) : ports.sourceEnv;
  const baseEnv: NodeJS.ProcessEnv = {
    ...cleanEnv,
    LANG: `${ports.readLocale().replace(/-/, '_')}.UTF-8`,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: ports.productName,
    TERM_PROGRAM_VERSION: ports.version,
    ...envFromConfig
  };

  // AppImage adds its mount path to PATH. Remove those entries before adding the CLI directory.
  if (baseEnv.APPIMAGE && baseEnv.APPDIR) {
    const appDir = baseEnv.APPDIR;
    baseEnv.PATH = [
      ports.cliDirectory,
      ...(baseEnv.PATH || '').split(':').filter((value) => !value.startsWith(appDir))
    ].join(':');
  }
  // Electron's default GOOGLE_API_KEY should not be inherited by the shell.
  if (baseEnv.GOOGLE_API_KEY && ports.sourceEnv.GOOGLE_API_KEY === baseEnv.GOOGLE_API_KEY) {
    delete baseEnv.GOOGLE_API_KEY;
  }
  return ports.decorateEnv(baseEnv);
};
