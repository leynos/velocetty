/**
 * @file Open the config file with platform-specific editor fallbacks.
 *
 * Select the associated editor or the Windows Notepad fallback here. Windows
 * launches delegate to `app/config/windows-editor.ts` through `launchEditor`;
 * the composition root exposes `openConfig` through the application commands.
 */

import {shell} from 'electron';

import * as Registry from 'native-reg';
import {isString} from '../utils/runtime-guards';

import {launchEditor, type MachineRoot} from './windows-editor';
import {cfgPath} from './paths';

const getUserChoiceKey = () => {
  try {
    // Load FileExts keys for .json5 files
    const fileExtsKeys = Registry.openKey(
      Registry.HKCU,
      String.raw`Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.json5`,
      Registry.Access.READ
    );
    const keys = fileExtsKeys ? Registry.enumKeyNames(fileExtsKeys) : [];
    Registry.closeKey(fileExtsKeys);

    // Find UserChoice key
    const userChoice = keys.find((k) => k.endsWith('UserChoice'));
    return userChoice
      ? `Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.json5\\${userChoice}`
      : userChoice;
  } catch (error) {
    console.error(error);
    return;
  }
};

const hasDefaultSet = () => {
  const userChoice = getUserChoiceKey();
  if (!userChoice) return false;

  try {
    const userChoiceKey = Registry.openKey(Registry.HKCU, userChoice, Registry.Access.READ);
    if (!userChoiceKey) {
      return false;
    }

    let progId = '';
    try {
      const registryValue = Registry.queryValue(userChoiceKey, 'ProgId');
      progId = isString(registryValue) ? registryValue : '';
    } finally {
      Registry.closeKey(userChoiceKey);
    }

    const hasDefaultProgramConfigured = progId.length > 0;

    return hasDefaultProgramConfigured;
  } catch (error) {
    console.error(error);
    return false;
  }
};

const readMachineRoot = (): MachineRoot => {
  try {
    const value = Registry.getValue(
      Registry.HKLM,
      String.raw`SOFTWARE\Microsoft\Windows NT\CurrentVersion`,
      'SystemRoot'
    );
    return isString(value) ? value : null;
  } catch {
    return {kind: 'read-error'};
  }
};

const openNotepad = (file: string) => launchEditor(file, readMachineRoot);

const openConfig = () => {
  // If the user has no default editor for .json5 files, fallback to notepad.
  if (process.platform === 'win32') {
    try {
      if (hasDefaultSet()) {
        return shell.openPath(cfgPath).then((error) => error === '');
      }
      console.warn('No default app set for .json5 files, using notepad.exe fallback');
    } catch (error) {
      console.error('Open config with default app error:', error);
    }
    return openNotepad(cfgPath);
  }
  return shell.openPath(cfgPath).then((error) => error === '');
};

export default openConfig;
