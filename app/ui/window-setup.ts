/** @file Adapt window configuration and directory selection to the Electron host. */
import type {BrowserWindowConstructorOptions} from 'electron';
import type {configOptions} from '@shared/types/config';
import type Session from '../session';
import isDev from 'electron-is-dev';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';
import {
  launchWorkingDirectory as selectLaunchDirectory,
  preservedWorkingDirectory as selectPreservedDirectory
} from '../utils/session-working-directory';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {getWorkingDirectoryFromPID} from 'native-process-working-directory';
import {icon, homeDirectory} from '../config/paths';

/** Builds Electron options before plugin decoration. Example: createWindowOptions(cfg, {width: 800}). */
export function createWindowOptions(
  cfg: configOptions,
  options: BrowserWindowConstructorOptions
): BrowserWindowConstructorOptions {
  return {
    minWidth: 370,
    minHeight: 190,
    backgroundColor: toElectronBackgroundColor(cfg.backgroundColor || '#000'),
    titleBarStyle: 'hiddenInset',
    title: 'Hyper.app',
    // we want to go frameless on Windows and Linux
    frame: process.platform === 'darwin',
    transparent: process.platform === 'darwin',
    icon,
    show: Boolean(process.env.HYPER_DEBUG || process.env.HYPERTERM_DEBUG || isDev),
    acceptFirstMouse: true,
    webPreferences: {
      nodeIntegration: true,
      navigateOnDragDrop: true,
      contextIsolation: false
    },
    ...options
  };
}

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
