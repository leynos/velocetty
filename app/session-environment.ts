/** @file Builds the environment passed to a session shell. */
import path from 'node:path';

import osLocale from 'os-locale';
import shellEnv from 'shell-env';

import * as config from './config';
import {cliScriptPath} from './config/paths';
import {productName, version} from './package.json';
import {getDecoratedEnv} from './plugins';

/** Creates the profile-aware environment used when spawning a PTY.
 *
 * @example
 * ```ts
 * const env = createSessionEnvironment('default', '/bin/bash');
 * ```
 */
export const createSessionEnvironment = (profile: string, shell: string): NodeJS.ProcessEnv => {
  const envFromConfig = config.getProfileConfig(profile).env;
  const cleanEnv = process.env.APPIMAGE && process.env.APPDIR ? shellEnv.sync(shell) : process.env;
  const baseEnv: NodeJS.ProcessEnv = {
    ...cleanEnv,
    LANG: `${osLocale.sync().replace(/-/, '_')}.UTF-8`,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: productName,
    TERM_PROGRAM_VERSION: version,
    ...envFromConfig
  };

  // AppImage adds its mount path to PATH. Remove those entries before adding the CLI directory.
  if (baseEnv.APPIMAGE && baseEnv.APPDIR) {
    const appDir = baseEnv.APPDIR;
    baseEnv.PATH = [
      path.dirname(cliScriptPath),
      ...(baseEnv.PATH || '').split(':').filter((value) => !value.startsWith(appDir))
    ].join(':');
  }
  // Electron's default GOOGLE_API_KEY should not be inherited by the shell.
  if (baseEnv.GOOGLE_API_KEY && process.env.GOOGLE_API_KEY === baseEnv.GOOGLE_API_KEY) {
    delete baseEnv.GOOGLE_API_KEY;
  }
  return getDecoratedEnv(baseEnv);
};
