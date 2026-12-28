/** @file Check Linux launcher selection and validation as separate operations. */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {selectElectronEntry, verifyLinuxLauncher, type LauncherFiles} from '../../bin/package-linux/launcher';

function launcherFiles(runtimeExists: boolean, launcher = '#!/bin/sh\nexec hyper-electron "$@"\n', entry = launcher) {
  const accessCalls: Array<{file: string; permission: 'read' | 'execute'}> = [];
  const textCalls: string[] = [];
  const stage = 'dist/linux-unpacked';
  const paths: LauncherFiles = {
    exists: async (file) => file === path.join(stage, 'hyper-electron') && runtimeExists,
    access: async (file, permission) => {
      accessCalls.push({file, permission});
    },
    text: async (file) => {
      textCalls.push(file);
      return file === path.join(stage, 'resources/bin/hyper-launch') ? launcher : entry;
    }
  };
  return {accessCalls, paths, stage, textCalls};
}

test('selects the native runtime path without validating launcher contents', async () => {
  const {accessCalls, paths, stage, textCalls} = launcherFiles(true);

  await expect(selectElectronEntry(stage, paths)).resolves.toBe(path.join(stage, 'hyper-electron'));
  expect(accessCalls).toEqual([]);
  expect(textCalls).toEqual([]);
});

test('selects the public launcher when no native runtime is staged', async () => {
  const {paths, stage} = launcherFiles(false);

  await expect(selectElectronEntry(stage, paths)).resolves.toBe(path.join(stage, 'hyper'));
});

test('validates wrapper access and matching launcher text separately', async () => {
  const {accessCalls, paths, stage, textCalls} = launcherFiles(true);

  await expect(verifyLinuxLauncher(stage, paths)).resolves.toBeUndefined();
  expect(accessCalls).toEqual([
    {file: path.join(stage, 'hyper'), permission: 'execute'},
    {file: path.join(stage, 'hyper-electron'), permission: 'execute'},
    {file: path.join(stage, 'resources/bin/hyper-start.mjs'), permission: 'read'},
    {file: path.join(stage, 'resources/bin/hyper-ozone.mjs'), permission: 'read'}
  ]);
  expect(textCalls).toEqual([path.join(stage, 'resources/bin/hyper-launch'), path.join(stage, 'hyper')]);
});

test('rejects launcher text that differs from the shipped template', async () => {
  const {paths, stage} = launcherFiles(true, '#!/bin/sh\nexec hyper-electron "$@"\n', '#!/bin/sh\nexit 1\n');

  await expect(verifyLinuxLauncher(stage, paths)).rejects.toThrow('Unexpected Linux launcher');
});
