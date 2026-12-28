/** @file Build the Windows PTY startup probe used by the portable weekly smoke. */
import fs from 'node:fs/promises';
import path from 'node:path';

const startupFileName = 'weekly-startup.cmd';
const markerFileName = 'weekly-started';

export type WindowsPtyStartup = Readonly<{
  scriptPath: string;
  markerPath: string;
  scriptContents: string;
  shell: 'cmd.exe';
  shellArgs: readonly ['/d', '/k', string];
}>;

/** Example: pass a raw batch path so node-pty quotes spaces exactly once. */
export function windowsPtyStartup(profileHome: string): WindowsPtyStartup {
  if (!path.win32.isAbsolute(profileHome)) {
    throw new Error('Expected an absolute Windows profile directory');
  }

  const scriptPath = path.win32.join(profileHome, startupFileName);
  return {
    scriptPath,
    markerPath: path.win32.join(profileHome, markerFileName),
    scriptContents: '@cd /d "%~dp0" || exit /b 1\r\n@echo started > weekly-started\r\n',
    shell: 'cmd.exe',
    // node-pty escapes literal quotes and encloses paths containing spaces.
    shellArgs: ['/d', '/k', scriptPath]
  };
}

/** Write the CRLF batch file that marks the first successful Windows PTY start. */
export async function writeWindowsPtyStartup(profileHome: string): Promise<WindowsPtyStartup> {
  const startup = windowsPtyStartup(profileHome);
  await fs.writeFile(startup.scriptPath, startup.scriptContents, 'utf8');
  return startup;
}
