/** @file Verify the POSIX CLI retry uses the argument-safe helper through the installer. */
import * as fs from 'node:fs';
import {fileURLToPath} from 'node:url';

import {expect, mock, test} from 'bun:test';

import {registerModuleMock} from '../testUtils/mock-module';

const cliScriptPath = '/opt/Velocetty App/bin/hyper';
const cliLinkPath = '/usr/local/bin/hyper';
const missingLink = Object.assign(new Error('missing link'), {code: 'ENOENT'});
const deniedLink = Object.assign(new Error('permission denied'), {code: 'EACCES'});
const notifications: Array<{title: string; body: string}> = [];
const helperCalls: Array<readonly [string, string]> = [];
const copiedCommands: string[] = [];
let shouldDeny = true;
let shouldHelperFail = false;
let dialogResponse = 0;
let linkText = 'ln -sf source destination';
const prompts: Array<{detail: string; buttons: string[]}> = [];

registerModuleMock('node:fs', () => ({
  ...fs,
  existsSync: () => true,
  readlink: (_path: string, callback: (error: Error) => void) => callback(missingLink),
  symlink: (_source: string, _destination: string, callback: (error: Error | null) => void) =>
    callback(shouldDeny ? deniedLink : null)
}));
const electronModule = () => ({
  clipboard: {writeText: mock((text: string) => copiedCommands.push(text))},
  dialog: {
    showMessageBox: mock(async (prompt: {detail: string; buttons: string[]}) => {
      prompts.push(prompt);
      return {response: dialogResponse};
    })
  }
});
registerModuleMock('electron', electronModule);
registerModuleMock(fileURLToPath(new URL('../../app/node_modules/electron/index.js', import.meta.url)), electronModule);
registerModuleMock('../../app/config/paths', () => ({cliScriptPath, cliLinkPath}));
registerModuleMock('../../app/notify', () => ({
  default: (title: string, body: string) => notifications.push({title, body})
}));
const recordRetry = async (source: string, destination: string) => {
  helperCalls.push([source, destination]);
  if (shouldHelperFail) throw new Error('helper refused');
};
const unexpectedRetry = async () => {
  throw new Error('Unexpected platform for retry');
};
registerModuleMock('../../app/utils/cli-link-command', () => ({
  cliLinkCommand: () => linkText,
  installLinuxLink: process.platform === 'linux' ? recordRetry : unexpectedRetry,
  installMacLink: process.platform === 'darwin' ? recordRetry : unexpectedRetry
}));

const verifyUncopyablePaths = async (installCLI: typeof import('../../app/utils/cli-install').installCLI) => {
  dialogResponse = 1;
  for (const control of ['\n', '\r', '\t', '\u001B', '\u007F', '\u0085']) {
    linkText = `ln -sf '/opt/A${control}B' destination`;
    await installCLI(true);
    expect(prompts.at(-1)?.buttons).toEqual(['OK', 'Cancel']);
    expect(prompts.at(-1)?.detail).toContain('control character');
    expect(prompts.at(-1)?.detail).not.toContain('/opt/');
  }
};

test.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')(
  'POSIX CLI retries run the helper only when accepted and report each result',
  async () => {
    const priorAppImage = process.env.APPIMAGE;
    delete process.env.APPIMAGE;
    try {
      const {installCLI} = await import('../../app/utils/cli-install');
      shouldDeny = false;
      await installCLI(true);
      expect(helperCalls).toHaveLength(0);
      expect(notifications.at(-1)?.title).toBe('Hyper CLI installed');
      shouldDeny = true;
      await installCLI(true);
      expect(helperCalls).toEqual([[cliScriptPath, cliLinkPath]]);
      expect(notifications.at(-1)?.title).toBe('Hyper CLI installed');

      shouldHelperFail = true;
      await installCLI(true);
      expect(helperCalls).toEqual([
        [cliScriptPath, cliLinkPath],
        [cliScriptPath, cliLinkPath]
      ]);
      expect(notifications.at(-1)).toEqual({
        title: 'Hyper CLI installation failed',
        body: 'Symlink creation failed: Error: helper refused'
      });

      shouldHelperFail = false;
      for (const response of [1, 2]) {
        dialogResponse = response;
        const copiesBefore = copiedCommands.length;
        await installCLI(true);
        expect(helperCalls).toHaveLength(2);
        expect(notifications.at(-1)).toEqual({
          title: 'Hyper CLI installation failed',
          body: 'Symlink creation failed: EACCES (permission denied)'
        });
        expect(copiedCommands).toHaveLength(copiesBefore + (response === 1 ? 1 : 0));
      }
      await verifyUncopyablePaths(installCLI);
      expect(helperCalls).toHaveLength(2);
      expect(copiedCommands).toEqual(['sudo ln -sf source destination']);
    } finally {
      dialogResponse = 0;
      shouldHelperFail = false;
      if (priorAppImage === undefined) delete process.env.APPIMAGE;
      else process.env.APPIMAGE = priorAppImage;
    }
  }
);
