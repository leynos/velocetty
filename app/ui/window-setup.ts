/** @file Adapt window configuration and directory selection to the Electron host.
 * window.ts uses launchWorkingDirectory for new sessions and preservedWorkingDirectory to retain a previous
 * directory.
 */
import type {configOptions} from '@shared/types/config';
import type Session from '../session';
import {
  launchWorkingDirectory as selectLaunchDirectory,
  preservedWorkingDirectory as selectPreservedDirectory
} from '../utils/session-working-directory';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {getWorkingDirectoryFromPID} from 'native-process-working-directory';
import {homeDirectory} from '../config/paths';

/** Resolves the launch directory after platform argument normalization. Example: launchWorkingDirectory(cfg.workingDirectory, argv, platform). */
export function launchWorkingDirectory(
  configuredDirectory: string | undefined,
  argv: readonly string[],
  platform: string
): string {
  return selectLaunchDirectory({argument: argv[1], platform, configuredDirectory, homeDirectory}, path);
}

/** Carries a matching pane's valid directory into a new session. Example: preservedWorkingDirectory(cfg, active, profile). */
export function preservedWorkingDirectory(cfg: configOptions, active: Session | undefined, profile: string): string {
  return selectPreservedDirectory(
    {preserveCWD: cfg.preserveCWD, active, profile},
    {
      isAbsolute: path.isAbsolute,
      exists: existsSync,
      read: getWorkingDirectoryFromPID,
      reportReadError: (error) => console.error(error)
    }
  );
}
