/** @file Preserve packaged Linux display switches across the CLI's directory parser. */
import path from 'node:path';

import {isOzoneOverride} from '../build/linux/hyper-ozone.mjs';

/** Builds the environment the launched app should inherit. */
export const buildLaunchEnv = (isVerbose: boolean): NodeJS.ProcessEnv => {
  const env = Object.assign({}, process.env, {
    // this will signal Hyper that it was spawned from this module
    HYPER_CLI: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1'
  });

  delete env.ELECTRON_RUN_AS_NODE;

  if (isVerbose) {
    env.ELECTRON_ENABLE_LOGGING = '1';
  }
  return env;
};

/** Example: /opt/Hyper/hyper-electron returns the adjacent /opt/Hyper/hyper launcher. */
export const guiExecutable = (platform: string, executable: string) =>
  platform === 'linux' && path.basename(executable) === 'hyper-electron'
    ? path.join(path.dirname(executable), 'hyper')
    : executable;

/** Example: a literal --ozone-platform=x11 after -- remains a directory name. */
export function partitionDisplayFlags(platform: string, argv: string[]) {
  const display: string[] = [];
  if (platform !== 'linux') return {command: argv, display};
  const separator = argv.indexOf('--');
  const command = argv.filter((argument, index) => {
    if (index < 2) return true;
    if (separator !== -1 && index >= separator) return true;
    if (!isOzoneOverride(argument)) return true;
    display.push(argument);
    return false;
  });
  return {command, display};
}
