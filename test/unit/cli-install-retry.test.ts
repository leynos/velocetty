/** @file Verify the Linux CLI retry uses the argument-safe helper through the installer. */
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
let shouldHelperFail = false;

registerModuleMock('node:fs', () => ({
  ...fs,
  existsSync: () => true,
  readlink: (_path: string, callback: (error: Error) => void) => callback(missingLink),
  symlink: (_source: string, _destination: string, callback: (error: Error) => void) => callback(deniedLink)
}));
const electronModule = () => ({
  clipboard: {writeText: mock(() => {})},
  dialog: {showMessageBox: mock(async () => ({response: 0}))}
});
registerModuleMock('electron', electronModule);
registerModuleMock(fileURLToPath(new URL('../../app/node_modules/electron/index.js', import.meta.url)), electronModule);
registerModuleMock('sudo-prompt', () => ({
  default: {
    exec: () => {
      throw new Error('Shell-based elevation must not run on Linux');
    }
  }
}));
registerModuleMock('../../app/config/paths', () => ({cliScriptPath, cliLinkPath}));
registerModuleMock('../../app/notify', () => ({
  default: (title: string, body: string) => notifications.push({title, body})
}));
registerModuleMock('../../app/utils/cli-link-command', () => ({
  cliLinkCommand: () => 'ln -sf source destination',
  installLinuxLink: async (source: string, destination: string) => {
    helperCalls.push([source, destination]);
    if (shouldHelperFail) throw new Error('helper refused');
  }
}));

test.skipIf(process.platform !== 'linux')(
  'accepted Linux CLI retries use the helper and report its result',
  async () => {
    const priorAppImage = process.env.APPIMAGE;
    delete process.env.APPIMAGE;
    try {
      const {installCLI} = await import('../../app/utils/cli-install');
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
    } finally {
      if (priorAppImage === undefined) delete process.env.APPIMAGE;
      else process.env.APPIMAGE = priorAppImage;
    }
  }
);
