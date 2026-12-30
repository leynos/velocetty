/**
 * @file Seed an isolated profile and start Electron with failure cleanup.
 * Replay orchestration uses `setup` before a pass begins; its injected launch
 * and profile ports keep startup failure paths independently testable.
 */
import type {_electron} from 'playwright';
import type {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {replayBackendSettings, type ReplayBackend} from './backend-settings';

export type LaunchPorts = {launchApp: typeof _electron.launch; createProfile: typeof createIsolatedE2EEnvironment};
export type LaunchSettings = {
  backend?: ReplayBackend;
  chromiumArgs?: readonly string[];
  seed: string;
  executablePath: string;
  entry: string;
  locale: string;
  fontConfigPath: string;
};

// Only suppress secondary failures when a primary error is already being propagated.
export async function afterFailure(
  step: 'uninstall probe' | 'write report' | 'close Electron' | 'remove profile',
  command: () => Promise<void>
) {
  try {
    await command();
  } catch (error) {
    console.warn('Secondary replay failure', {step}, error);
  }
}

export async function setup(options: LaunchSettings, {launchApp, createProfile}: LaunchPorts) {
  const {executablePath, entry, locale, fontConfigPath} = options;
  const profile = await createProfile();
  try {
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: options.seed
    });
    const app = await launchApp({
      executablePath,
      args: [
        '--no-sandbox',
        '--force-device-scale-factor=1',
        ...(options.chromiumArgs ?? replayBackendSettings(options.backend ?? 'webgl').chromiumArgs),
        entry
      ],
      env: {
        ...profile.env,
        FONTCONFIG_FILE: fontConfigPath,
        LANG: locale,
        LC_ALL: locale,
        LC_CTYPE: locale,
        RUN_E2E: '1'
      }
    });
    return {app, profile};
  } catch (error) {
    await afterFailure('remove profile', () => profile.cleanup());
    throw error;
  }
}
